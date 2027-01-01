import { connectPlugin } from "./plugin.ts";

export const messages = connectPlugin.messages({
	en: {
		kindTitle: "NodeTool Connection",
		tickRead: "View status",
		tickManage: "Manage connection",
		tickRun: "Run paid jobs",
		tickPropose: "Propose runs",
		requestRunTitle: "Approve NodeTool run",
		statusOnline: "Connected",
		statusOffline: "Offline",
		statusUnconfigured: "Not configured",
		budgetDisabled: "Paid runs disabled (no daily budget set)",
		saveButton: "Save connection",
		testButton: "Test connection",
		clearTokenButton: "Clear token",
		signInOAuth: "Sign in with NodeTool",
		signInApiToken: "API token",
		signInButton: "Sign in",
		signInAgainButton: "Sign in again",
	},
});
