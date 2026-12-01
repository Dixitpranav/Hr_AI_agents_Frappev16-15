import frappe
from frappe import _
from frappe.model.document import Document


class AIAgentSettings(Document):
    def validate(self):
        for f in ("log_retention_months", "content_retention_months"):
            if (self.get(f) or 0) < 6:
                frappe.throw(_("{0} cannot be below 6 months").format(self.meta.get_label(f)))
        if self.enabled:
            self._warn_incomplete_provider()
        if self.kill_switch and not self.kill_reason:
            self.kill_reason = frappe.session.user
        for f in ("w_must","w_nice","w_exp","w_role","w_edu","w_loc","w_sal"):
            if (self.get(f) or 0) < 0:
                frappe.throw(_("Weights cannot be negative"))

    def _warn_incomplete_provider(self):
        if self.provider == "Azure OpenAI":
            missing = not (self.azure_endpoint and self.default_model)
            msg = _("Azure endpoint and default model (deployment name) are needed before models can be called.")
        else:
            entra = self.copilot_auth_method == "Entra ID (service principal)"
            creds = (self.copilot_tenant_id and self.copilot_client_id) if entra else True
            missing = not (self.copilot_endpoint and self.default_model and creds)
            msg = _("Copilot endpoint, default model (deployment name) and credentials are needed before models can be called.")
        if missing:
            frappe.msgprint(msg, indicator="orange")

    def on_update(self):
        frappe.cache.delete_key("hr_ai_agents_boot")
