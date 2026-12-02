// A browser's own banner for what is new while this tab is not in front: the
// Notification API, which a person allows for the site once, when asked on
// a click (`BannerAsk`). A tab has to be open for one to show.

import type { BannerAsk } from "../backend";
import { NOTIFIED_EACH, newNotifications, type CloudNotification } from "../cloud";

/** The question, where this browser has banners to ask about. */
export function bannerAsk(): BannerAsk | undefined {
  if (typeof Notification === "undefined") return undefined;
  return {
    open: () => Notification.permission === "default",
    ask: async () => (await Notification.requestPermission()) === "granted",
  };
}

/** Say what is new in the browser's own banners, where it allows them: each
 *  on its own, or one line for many (`NOTIFIED_EACH`). Choosing one brings
 *  this tab forward and calls `onOpen` with what it was about: its
 *  notification, or null for the line that stands for many. */
export function showBanners(title: string, items: CloudNotification[], onOpen: (item: CloudNotification | null) => void): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const show = (body: string, tag: string, item: CloudNotification | null) => {
    const banner = new Notification(title, { body, tag });
    banner.onclick = () => {
      banner.close();
      window.focus();
      onOpen(item);
    };
  };
  if (items.length > NOTIFIED_EACH) show(newNotifications(items.length), "doklin-new", null);
  // Oldest first, so the newest is the banner on top.
  else for (const item of [...items].reverse()) show(item.text, item.id, item);
}
