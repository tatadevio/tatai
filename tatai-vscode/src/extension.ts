import * as vscode from "vscode";
import { AgentViewProvider } from "./agentViewProvider";

export function activate(context: vscode.ExtensionContext) {
  const provider = new AgentViewProvider(context.extensionUri);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(AgentViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("tatai.openAgent", async () => {
      await vscode.commands.executeCommand("tatai.agentView.focus");
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("tatai.setApiBase", async () => {
      const cur = vscode.workspace.getConfiguration("tatai").get<string>("apiBase") || "";
      const next = await vscode.window.showInputBox({
        title: "tatAI API Base",
        value: cur || "https://www.tatai.cloud",
        prompt: "Base URL for tatAI APIs",
      });
      if (next != null) {
        await vscode.workspace.getConfiguration("tatai").update("apiBase", next, true);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("tatai.setToken", async () => {
      const next = await vscode.window.showInputBox({
        title: "tatAI Auth Token",
        prompt: "Paste a Firebase ID token (from a signed-in tatai.cloud session). Dev only — Sign-in UI comes next.",
        password: true,
        ignoreFocusOut: true,
      });
      if (next != null) {
        await vscode.workspace.getConfiguration("tatai").update("authToken", next, true);
        void vscode.window.showInformationMessage("tatAI token saved in settings (user).");
      }
    }),
  );
}

export function deactivate() {}
