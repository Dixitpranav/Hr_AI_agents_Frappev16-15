"""Provider adapter. Internal message format (chat-completions style):

  {"role": "system"|"user", "content": str}
  {"role": "assistant", "content": str, "tool_calls": [{"id", "name", "args": dict}]}
  {"role": "tool", "tool_call_id": str, "content": str}

Every provider returns the same shape:
  {"text": str, "tool_calls": [{"id","name","args"}], "usage": {"input": int, "output": int}, "model": str}

Providers:
  COPILOT ("Copilot (Azure AI Foundry)") - Microsoft Copilot stack model deployments served by
      Azure AI Foundry (Azure AI Model Inference API, /models/chat/completions). Auth with an
      API key or with a Microsoft Entra ID service principal (client-credentials flow).
  AZURE ("Azure OpenAI") - Azure OpenAI deployments (/openai/deployments/<name>/chat/completions).
"""
import json
import time

import requests

COPILOT = "Copilot (Azure AI Foundry)"
AZURE = "Azure OpenAI"

COPILOT_DEFAULT_API_VERSION = "2024-05-01-preview"
COPILOT_DEFAULT_SCOPE = "https://cognitiveservices.azure.com/.default"
AZURE_DEFAULT_API_VERSION = "2024-10-21"
AUTH_KEY = "API key"
AUTH_ENTRA = "Entra ID (service principal)"


class ProviderError(Exception):
    pass


# ---------- payload converters (pure, unit-tested) ----------
def to_chat_tools(tools):
    return [
        {"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["schema"]}}
        for t in tools
    ]


def messages_to_chat(messages):
    out = []
    for m in messages:
        if m["role"] == "assistant" and m.get("tool_calls"):
            out.append(
                {
                    "role": "assistant",
                    "content": m.get("content") or None,
                    "tool_calls": [
                        {
                            "id": tc["id"],
                            "type": "function",
                            "function": {"name": tc["name"], "arguments": json.dumps(tc["args"])},
                        }
                        for tc in m["tool_calls"]
                    ],
                }
            )
        else:
            out.append(dict(m))
    return out


def parse_chat_response(data):
    choice = (data.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    calls = []
    for tc in msg.get("tool_calls") or []:
        fn = tc.get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except ValueError:
            args = {}
        calls.append({"id": tc.get("id"), "name": fn.get("name"), "args": args})
    usage = data.get("usage") or {}
    return {
        "text": msg.get("content") or "",
        "tool_calls": calls,
        "usage": {"input": usage.get("prompt_tokens", 0), "output": usage.get("completion_tokens", 0)},
        "model": data.get("model"),
    }


def copilot_url(endpoint, api_version=None):
    """Accepts any of:
       https://<resource>.services.ai.azure.com
       https://<resource>.services.ai.azure.com/models
       https://<resource>.services.ai.azure.com/models/chat/completions[?api-version=...]
    and returns the full chat-completions URL with an api-version."""
    url = (endpoint or "").strip().rstrip("/")
    if not url:
        raise ProviderError("Copilot endpoint is not configured")
    if "?" in url:
        return url  # caller supplied a complete URL incl. query string
    if not url.endswith("/chat/completions"):
        url = url + ("/chat/completions" if url.endswith("/models") else "/models/chat/completions")
    return f"{url}?api-version={api_version or COPILOT_DEFAULT_API_VERSION}"


# ---------- credentials ----------
def has_credentials(provider, cfg):
    """True when cfg holds enough to authenticate (no network call)."""
    if not cfg.get("endpoint"):
        return False
    if provider == COPILOT and cfg.get("auth_method") == AUTH_ENTRA:
        return bool(cfg.get("tenant_id") and cfg.get("client_id") and cfg.get("client_secret"))
    return bool(cfg.get("api_key"))


_TOKENS = {}  # (tenant, client, scope) -> (token, expires_at); per worker process


def entra_token(cfg):
    key = (cfg["tenant_id"], cfg["client_id"], cfg.get("scope") or COPILOT_DEFAULT_SCOPE)
    hit = _TOKENS.get(key)
    if hit and hit[1] - 120 > time.time():
        return hit[0]
    url = f"https://login.microsoftonline.com/{cfg['tenant_id']}/oauth2/v2.0/token"
    form = {
        "grant_type": "client_credentials",
        "client_id": cfg["client_id"],
        "client_secret": cfg["client_secret"],
        "scope": key[2],
    }
    try:
        r = requests.post(url, data=form, timeout=cfg.get("timeout", 60))
    except requests.RequestException as e:
        raise ProviderError(f"Entra ID token request failed: {e}")
    if r.status_code != 200:
        raise ProviderError(f"Entra ID token request failed: HTTP {r.status_code}: {r.text[:300]}")
    data = r.json()
    _TOKENS[key] = (data["access_token"], time.time() + int(data.get("expires_in") or 3600))
    return data["access_token"]


# ---------- HTTP ----------
def _post(url, headers, body, timeout):
    last = None
    for attempt in range(3):
        try:
            r = requests.post(url, headers=headers, json=body, timeout=timeout)
        except requests.RequestException as e:
            last = f"network error: {e}"
        else:
            if r.status_code == 200:
                return r.json()
            last = f"HTTP {r.status_code}: {r.text[:300]}"
            if r.status_code not in (408, 409, 429, 500, 502, 503, 504):
                break
        time.sleep(1.5 * (attempt + 1))
    raise ProviderError(last or "unknown provider error")


def call_copilot(cfg, model, messages, tools, max_tokens):
    """cfg: dict(endpoint, api_version, auth_method, api_key | tenant_id+client_id+client_secret+scope,
    timeout, temperature). model = Foundry deployment / model name."""
    url = copilot_url(cfg.get("endpoint"), cfg.get("api_version"))
    headers = {"Content-Type": "application/json"}
    if cfg.get("auth_method") == AUTH_ENTRA:
        headers["Authorization"] = f"Bearer {entra_token(cfg)}"
    else:
        headers["api-key"] = cfg["api_key"]
    body = {
        "model": model,
        "messages": messages_to_chat(messages),
        "max_tokens": max_tokens,
        "temperature": cfg.get("temperature", 0.2),
    }
    if tools:
        body["tools"] = to_chat_tools(tools)
    data = _post(url, headers, body, cfg.get("timeout", 60))
    out = parse_chat_response(data)
    out["model"] = out.get("model") or model
    return out


def call_azure(cfg, model, messages, tools, max_tokens):
    """cfg: dict(endpoint, api_key, api_version, timeout). model = Azure deployment name."""
    url = (
        f"{cfg['endpoint'].rstrip('/')}/openai/deployments/{model}/chat/completions"
        f"?api-version={cfg.get('api_version') or AZURE_DEFAULT_API_VERSION}"
    )
    body = {"messages": messages_to_chat(messages), "max_completion_tokens": max_tokens}
    if tools:
        body["tools"] = to_chat_tools(tools)
    data = _post(url, {"api-key": cfg["api_key"], "Content-Type": "application/json"}, body, cfg.get("timeout", 60))
    out = parse_chat_response(data)
    out["model"] = model
    return out


PROVIDERS = {COPILOT: call_copilot, AZURE: call_azure}


def chat(provider, cfg, model, messages, tools=None, max_tokens=1500, fallback_model=None):
    fn = PROVIDERS.get(provider)
    if not fn:
        raise ProviderError(f"Unknown provider '{provider}'")
    if not has_credentials(provider, cfg):
        raise ProviderError(f"Endpoint or credentials are not configured for {provider}")
    try:
        return fn(cfg, model, messages, tools or [], max_tokens)
    except ProviderError:
        if fallback_model and fallback_model != model:
            return fn(cfg, fallback_model, messages, tools or [], max_tokens)
        raise
