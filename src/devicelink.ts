import { Modal, Notice } from "obsidian";
import qrcode from "qrcode-generator";
import type { VaultInfo } from "./api";
import { unlock } from "./crypto";
import { currentLang, errorText, t, tn } from "./i18n";
import type ObsyncPlugin from "./main";
import { newerServerNeeded } from "./versionsview";

// What the QR code's page (obsyncian.com/connect) opens:
// obsidian://syncian-connect?token=…
export const CONNECT_ACTION = "syncian-connect";

// The token is after the "#", which browsers keep to themselves.
export function connectUrl(serverUrl: string, token: string, lang: string): string {
  return `${serverUrl.trim().replace(/\/+$/, "")}/connect?lang=${lang === "ru" ? "ru" : "en"}#${token}`;
}

export function isLinkToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9]{32}$/.test(value);
}

// One SVG path of unit squares; `quiet` is the empty border scanners need.
export function qrPath(text: string, quiet = 4): { size: number; d: string } {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  return { size: n + 2 * quiet, d };
}

// On a device that is connected: a one-time code for another one. The vault's
// passphrase is never part of it.
export class ConnectDeviceModal extends Modal {
  constructor(private plugin: ObsyncPlugin) {
    super(plugin.app);
  }

  onOpen(): void {
    this.titleEl.setText(t("Connect another device"));
    void this.make();
  }

  private async make(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    const status = contentEl.createEl("p", { cls: "obsync-muted", text: t("Loading…") });
    const { settings, api } = this.plugin;
    let url: string;
    let minutes: number;
    try {
      const link = await api.createDeviceLink(settings.vaultId);
      url = connectUrl(settings.serverUrl, link.link_token, currentLang());
      minutes = Math.round(link.expires_in / 60);
    } catch (e) {
      status.setText(newerServerNeeded(e) ? t("not available on this server") : errorText(e));
      return;
    }
    status.remove();
    contentEl.createEl("p", { text: t("Point the other device's camera at the code. For a computer, copy the link and open it there.") });
    const { size, d } = qrPath(url);
    const svg = contentEl.createDiv({ cls: "obsync-qr" }).createSvg("svg", { attr: { viewBox: `0 0 ${size} ${size}`, role: "img", "aria-label": t("QR code") } });
    svg.createSvg("path", { attr: { d } });
    contentEl.createEl("p", {
      cls: "obsync-muted",
      text: tn("It works once, for {n} minute. Don't show it to anyone else: it gives access to your account.|It works once, for {n} minutes. Don't show it to anyone else: it gives access to your account.", minutes),
    });
    if (settings.vaultKeyCheck) contentEl.createEl("p", { cls: "obsync-muted", text: t("The passphrase isn't in the code. You'll type it on the other device.") });
    const buttons = contentEl.createDiv({ cls: "modal-button-container" });
    buttons.createEl("button", { text: t("Copy link"), cls: "mod-cta" }).onclick = async () => {
      await navigator.clipboard.writeText(url);
      new Notice(`Syncian: ${t("link copied.")}`);
    };
    buttons.createEl("button", { text: t("New code") }).onclick = () => void this.make();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// On the new device. Anyone can send a person a link, and one leading to a
// stranger's account would upload their notes there: so nothing happens until
// they've seen whose account and which vault it is, and agreed.
export class AcceptLinkModal extends Modal {
  constructor(private plugin: ObsyncPlugin, private token: string) {
    super(plugin.app);
  }

  onOpen(): void {
    this.titleEl.setText(t("Connect this device?"));
    const status = this.contentEl.createEl("p", { cls: "obsync-muted", text: t("Loading…") });
    this.plugin.api.previewDeviceLink(this.token).then(
      ({ identity, vault }) => {
        status.remove();
        this.ask(identity, vault);
      },
      (e: unknown) => status.setText(errorText(e))
    );
  }

  private ask(identity: string, vault: VaultInfo): void {
    const { contentEl } = this;
    contentEl.createEl("p", { text: t("The notes in \"{here}\" on this device will sync with this vault:", { here: this.app.vault.getName() }) });
    const list = contentEl.createEl("ul");
    list.createEl("li", { text: t("account: {identity}", { identity }) });
    list.createEl("li", { text: t("vault: {name}", { name: vault.name }) });
    contentEl.createEl("p", { text: t("Go on only if this is your account and you made the code yourself.") });

    let passphrase = this.plugin.settings.passphrase;
    if (vault.key_check) {
      contentEl.createEl("p", { text: t("This vault is encrypted. Enter its passphrase, the same as on your other device:") });
      const input = contentEl.createEl("input", { type: "password", cls: "obsync-confirm-name", attr: { autocomplete: "off" } });
      input.value = passphrase;
      input.oninput = () => (passphrase = input.value);
    }
    const buttons = contentEl.createDiv({ cls: "modal-button-container" });
    const go = buttons.createEl("button", { text: t("Connect"), cls: "mod-cta" });
    go.onclick = async () => {
      go.disabled = true;
      try {
        // Before the code is used up: a mistyped passphrase costs nothing.
        if (vault.key_check) await unlock(passphrase, vault.key_check);
        await this.plugin.connectByLink(this.token, vault.key_check ? passphrase : null);
        this.close();
      } catch (e) {
        go.disabled = false;
        new Notice(`Syncian: ${errorText(e)}`, 10_000);
      }
    };
    buttons.createEl("button", { text: t("Cancel") }).onclick = () => this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
