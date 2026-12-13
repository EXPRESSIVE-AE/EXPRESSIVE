import { useEffect } from "react";
import { Composer } from "./Composer";
import { Drawer } from "./Drawer";
import { ConfirmDialog, Dialog } from "./Dialog";
import { Icon } from "./icons";
import { InfoDialogs } from "./InfoDialogs";
import { KeyDialog } from "./KeyDialog";
import { MemoryList } from "./MemoryList";
import { Onboarding } from "./Onboarding";
import { OverlayScrollbar } from "./OverlayScrollbar";
import { Settings } from "./Settings";
import { isReadOnlySession } from "../controller";
import type { MessageKey } from "../../i18n";
import { useAgentState, useAppState, useController, useT } from "./store";
import { Transcript } from "./Transcript";
import { Pressable } from "./Pressable";
import { usePresence } from "./presence";
import { Welcome } from "./Welcome";

function greetingKey(hour: number): MessageKey {
  if (hour < 5) return "ui.greeting.night";
  if (hour < 11) return "ui.greeting.morning";
  if (hour < 17) return "ui.greeting.afternoon";
  return "ui.greeting.evening";
}

export function App() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const agent = useAgentState();
  const drawer = usePresence(app.drawerOpen);

  useEffect(() => {
    const suppress = (event: MouseEvent) => {
      if (!(event.target instanceof Element && event.target.closest("input, textarea"))) event.preventDefault();
    };
    document.addEventListener("contextmenu", suppress);
    return () => document.removeEventListener("contextmenu", suppress);
  }, []);

  if (!app.ready) return <div className="app" />;
  const className = `app lang-${app.language} text-${app.settings.textSize}`;
  const overlays = (
    <>
      <KeyDialog open={app.dialog === "key"} onClose={() => controller.setDialog(null)} />
      <OverlayScrollbar />
      <InfoDialogs dialog={app.dialog} onClose={() => controller.setDialog(null)} />
      <ConfirmDialog
        subject={app.dialog === "bypass" ? t("ui.mode.bypassWarning") : null}
        title={t("ui.mode.bypassTitle")}
        confirmLabel={t("ui.mode.switch")}
        onClose={() => controller.setDialog(null)}
        onConfirm={() => {
          controller.setDialog(null);
          void controller.updateSettings({ permissionMode: "bypass" });
        }}
      />
    </>
  );
  if (app.apiKeyTail === null) {
    return (
      <div className={className}>
        <Welcome />
        {overlays}
      </div>
    );
  }
  if (app.onboarding) {
    return (
      <div className={className}>
        <Onboarding />
        {overlays}
      </div>
    );
  }

  const transcript = agent.session?.transcript ?? [];
  return (
    <div className={className}>
      <div className="header">
        <Pressable className="icon-button" label={t("ui.sessions")} onPress={() => void controller.setDrawer(true)}>
          <Icon name="sidebarOpen" />
        </Pressable>
        <span className="header-title ellipsis">{agent.session?.title ?? t("ui.untitledChat")}</span>
      </div>
      {app.error && <div className="notice notice-error banner"><Icon name="alert" size={14} tone="danger" /><span>{app.error}</span></div>}
      <div className="main">
        {transcript.length > 0 ? (
          <Transcript items={transcript} queued={[...agent.pendingNow, ...agent.queue]} editingQueued={agent.editingQueued} running={agent.running} compact={app.settings.activityDisplay === "compact"} readOnly={isReadOnlySession(agent.session, app.project)} />
        ) : (
          <div className="greeting">{t(greetingKey(new Date().getHours()))}</div>
        )}
      </div>
      <Composer />
      {drawer.mounted && <Drawer visible={drawer.visible} />}
      <Dialog open={app.view === "settings"} size="large" title={t("ui.settings")} onClose={() => controller.setView("chat")}>
        <Settings />
      </Dialog>
      <Dialog open={app.dialog === "memory"} size="large" title={t("ui.settings.memoryManage")} onClose={() => controller.setDialog(null)}>
        <MemoryList />
      </Dialog>
      {overlays}
    </div>
  );
}
