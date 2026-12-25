// The Cloud window (gear → Cloud…, the workspace menu's Cloud…, People…,
// Devices… and Agents…, the sync line in the sidebar's footer, the Publish
// popover's list of pages). Its pages are listed down its left side, and
// nothing in it opens a second window: a page that needs another links to
// it, and the rail always shows where you are. The iPhone's Settings groups
// the same pages under the same names (ios/Doklin/WorkspaceSettings.swift:
// change both).
//
// Not connected: three doors — join a workspace with a line (an invite
// somebody sent, or a code from another device of your own), create one from
// this folder on a domain of your own, or recover one with its Cloudflare
// account after every device is gone.
//
// Connected, for everybody:
//   Sync              the phase, sync now / pause, whatever waits for a word,
//                     who else is here now, and taking this device out
//                     (CloudSync.tsx)
//   Published pages   every page you can open (PublishedPages.tsx)
//   Version history   a Mac's: the two horizons, the disk, the export, and
//                     Library's timeline (VersionsSettings.tsx)
//   Notifications     this device's banners, and whether the workspace tells
//                     closed iPhones (CloudNotify.tsx)
//   Integrations      the services whose things arrive here as notes, each
//                     with a page of its own (CloudIntegrations.tsx)
//   People, Devices, Agents   who has access and how (CloudPeople.tsx,
//                     CloudDevices.tsx, CloudAgents.tsx)
// and for the domain's superadmin (the owners see Cloudflare usage too):
//   Cloudflare usage  the plan, today's requests, and the account's counts
//                     against the plan (UsageView.tsx)
//   Drive storage     what the Drive holds, its limits, the bucket lock
//                     (DriveCloud.tsx)
//   Worker            its version and its update (WorkerUpdate.tsx)
//   Delete everything erase the domain, then the teardown prompt
//                     (CloudDelete.tsx)
//
// A page the person may not use is not listed, by the same table the domain
// decides with (`mayOn`), and neither is one the backend has no group for.
// A page keeps what it holds until the window closes — a code shown once, a
// half-typed invite, an update under way — so it is drawn on its first visit
// and only hidden after. While a page is mid-way through something that must
// not be cut (the worker being switched, the domain being erased), nothing
// closes and no other page opens.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { WorkerAnswer } from "../cloud-worker/src/wire";
import {
  browserAddress,
  inviteToSend,
  may,
  mayOn,
  versionsLine,
  workerAhead,
  workerBehind,
  type CloudPage,
  type CloudPendingAddsEvent,
  type CloudStatus,
} from "./cloud";
import { useDismiss } from "./dismiss";
import CloudDelete, { TearDown, type TornDown } from "./CloudDelete";
import CloudIntegrations, { IntegrationHead, useIntegrations, type IntegrationAt } from "./CloudIntegrations";
import CloudWebhook, { WebhookHead, useWebhook, type WebhookAt } from "./CloudWebhook";
import CloudAgents, { AgentHead, useAgents, type AgentAt } from "./CloudAgents";
import CloudDevices, { useDeviceAdding } from "./CloudDevices";
import CloudNotify from "./CloudNotify";
import CloudPeople, { NEW_INVITE, usePeople, type InviteDraft } from "./CloudPeople";
import { YOURS, type ListAt } from "./cloudParts";
import { agentsLede, devicesLede, peopleLede } from "./accessPage";
import CloudSync from "./CloudSync";
import DriveCloud from "./DriveCloud";
import { STORAGE_TITLE } from "./driveWords";
import { integrationsLede, railBadge } from "./integrationsPage";
import PublishedPages from "./PublishedPages";
import UsageView from "./UsageView";
import { VersionsBody } from "./VersionsSettings";
import type { VersionsStatus } from "./versions";
import WorkerUpdate from "./WorkerUpdate";
import { backend, type Versions } from "./backend";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

/** A page's mark in the rail: one stroke path, drawn like the app's other icons. */
const ICONS: Record<CloudPage, string> = {
  sync: "M21 12a9 9 0 1 1-3-6.7M21 4v5h-5",
  pages: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  history: "M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7M3 4v4h4",
  notify: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20h4",
  integrations: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3-6 7-6s7 2 7 6M17 4a4 4 0 0 1 0 7M22 21c0-3-2-5-4-5.5",
  devices: "M3 5h14v10H3zM1 19h18M19 9h4v11h-4z",
  agents: "M4 5h16v14H4zM8 10l3 2-3 2M13 15h3",
  usage: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  drive: "M3 14h18v6H3zM5 14l3-9h8l3 9M7 17h.01",
  worker: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
};

function PageIcon({ page }: { page: CloudPage }) {
  return (
    <svg className="cloud-rail-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[page]} />
    </svg>
  );
}

type RailItem = { page: CloudPage; label: string; badge?: ReactNode };

export default function CloudPanel({
  root,
  cloud,
  page,
  onPage,
  integration,
  onIntegration,
  agent,
  onAgent,
  onTaggable,
  pendingDeletePaths,
  pendingAdds,
  versions,
  banners,
  onToggleBanners,
  onClose,
  onConnect,
  onRecover,
  onRedeem,
  onOpenExternal,
  onOpenFile,
  onOpenLink,
  onWorkspaceHistory,
}: {
  /** The open workspace folder, if any. */
  root: string | null;
  /** Its status when it is connected. */
  cloud: CloudStatus | null;
  /** The page showing; one not offered here shows Sync. */
  page: CloudPage;
  onPage: (page: CloudPage) => void;
  /** On the Integrations page, the service whose own page shows. */
  integration: IntegrationAt;
  onIntegration: (at: IntegrationAt) => void;
  /** On the Agents page, what of it shows: an agent's page, or its webhook's. */
  agent: AgentAt;
  onAgent: (at: AgentAt) => void;
  /** An agent can be tagged from now on, or no more. */
  onTaggable: () => void;
  /** The paths of the held deletions, from the last event (may be empty after a relaunch). */
  pendingDeletePaths: string[];
  /** The held new documents' folders, from the last event for this workspace
   *  (null after a relaunch: the status still has the count). */
  pendingAdds: CloudPendingAddsEvent | null;
  /** A Mac's version store and its folders' statuses: the Version history page. */
  versions: { store: Versions; statuses: VersionsStatus[] } | null;
  /** This device's *Show banners*; null where it shows none of its own. */
  banners: boolean | null;
  onToggleBanners: () => void;
  onClose: () => void;
  onConnect: () => void;
  /** Every device is gone: get back in with the Cloudflare account — the
   *  wizard's recover mode (CloudSetup.tsx). */
  onRecover: () => void;
  /** This device has a line to join with — an invite, or a code from another
   *  device of its person's: the wizard's third mode (CloudSetup.tsx). */
  onRedeem: () => void;
  onOpenExternal: (url: string) => void;
  /** Open a published note in a tab (absolute path); the window closes. */
  onOpenFile: (path: string) => void;
  /** Open the note a link to a page names; the window closes. */
  onOpenLink: (url: string) => void;
  /** Library's timeline, in the main window; this one closes. */
  onWorkspaceHistory?: () => void;
}) {
  const { worker, domain, usage, access, drive, device, integrations, webhooks } = backend;
  // A page mid-way through something that must not be cut.
  const [held, setHeld] = useState(false);
  const holdWorker = useRef(false);
  const holdWipe = useRef(false);
  const hold = useCallback((which: "worker" | "wipe", on: boolean) => {
    (which === "worker" ? holdWorker : holdWipe).current = on;
    setHeld(holdWorker.current || holdWipe.current);
  }, []);
  const onHoldWorker = useCallback((on: boolean) => hold("worker", on), [hold]);
  const onHoldWipe = useCallback((on: boolean) => hold("wipe", on), [hold]);
  // Captured as the erase finished: the status is gone once the domain is empty.
  const [tornDown, setTornDown] = useState<TornDown | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  useDismiss(() => {
    if (!held) onClose();
  }, cardRef);
  // The keys are the window's while it is open, unless a field in it took
  // them already, and go back to what had them: opened from a comment, its
  // reply box would go on taking what is typed.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!cardRef.current?.contains(before)) cardRef.current?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, []);

  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1600);
    } catch {
      /* selectable text — copy by hand */
    }
  }, []);

  // What the worker runs and the latest release's, asked once when the
  // superadmin opens the window: the rail's badge, the Sync page's card and
  // the Worker page all read it.
  const updates = cloud != null && worker != null && mayOn(cloud, "workspace.manage");
  const [workerAnswer, setWorkerAnswer] = useState<WorkerAnswer | null>(null);
  const [workerError, setWorkerError] = useState<string | null>(null);
  const cloudRoot = cloud?.root ?? null;
  useEffect(() => {
    if (!updates || cloudRoot === null || !worker) return;
    let gone = false;
    worker
      .status(cloudRoot)
      .then((a) => !gone && setWorkerAnswer(a))
      .catch((e) => !gone && setWorkerError(errText(e)));
    return () => {
      gone = true;
    };
  }, [updates, cloudRoot, worker]);

  const connects = cloud != null && integrations != null && mayOn(cloud, "integrations.own");
  const connections = useIntegrations(connects ? cloudRoot : null);
  // The webhook that shows, of the agent it is of. Left, it leads back to
  // that agent.
  const webhook = useMemo<WebhookAt>(
    () => (agent?.page === "webhook" ? { id: agent.id, name: agent.name, moving: agent.moving, leaving: agent.leaving } : null),
    [agent],
  );
  const onWebhook = useCallback(
    (at: WebhookAt) => {
      if (at) onAgent({ page: "webhook", ...at });
      else if (agent?.page === "webhook") onAgent({ page: "agent", id: agent.id, name: agent.name });
    },
    [agent, onAgent],
  );
  const called = useWebhook(cloudRoot, webhook, onTaggable);

  // The pages this person has here, in the rail's groups.
  const groups: { label: string | null; items: RailItem[] }[] = [];
  if (cloud) {
    const manages = mayOn(cloud, "workspace.manage");
    const newer = workerAnswer?.latest && workerAnswer.latest.worker > workerAnswer.version;
    const own: RailItem[] = [
      { page: "sync", label: "Sync", badge: <span className={`cloud-dot phase-${cloud.phase}`} aria-hidden /> },
      { page: "pages", label: "Published pages", badge: cloud.public.length > 0 ? <span className="cloud-rail-count">{cloud.public.length}</span> : null },
    ];
    if (versions) own.push({ page: "history", label: "Version history" });
    if (banners !== null || cloud.push.on !== null) own.push({ page: "notify", label: "Notifications" });
    if (connects) {
      const { fix, connected } = railBadge(connections.lists);
      own.push({
        page: "integrations",
        label: "Integrations",
        badge: fix ? <span className="cloud-rail-pill">Fix</span> : connected > 0 ? <span className="cloud-rail-count">{connected}</span> : null,
      });
    }
    groups.push({ label: null, items: own });
    if (access) {
      const who: RailItem[] = [{ page: "people", label: "People" }];
      if (mayOn(cloud, "devices.own")) who.push({ page: "devices", label: "Devices" });
      if (mayOn(cloud, "agents.own")) who.push({ page: "agents", label: "Agents" });
      groups.push({ label: "People", items: who });
    }
    const run: RailItem[] = [];
    if (usage && mayOn(cloud, "usage.see")) run.push({ page: "usage", label: "Cloudflare usage" });
    if (drive && manages) run.push({ page: "drive", label: STORAGE_TITLE });
    if (updates) {
      const behind = workerBehind(cloud);
      run.push({
        page: "worker",
        label: "Worker",
        badge: behind || newer ? <span className="cloud-rail-pill">Update</span> : workerAhead(cloud) ? <span className="cloud-rail-pill">Newer</span> : null,
      });
    }
    if (run.length > 0) groups.push({ label: "Domain", items: run });
  }
  const erases = cloud != null && domain != null && mayOn(cloud, "workspace.manage");
  const offered = new Set<CloudPage>(groups.flatMap((g) => g.items.map((i) => i.page)));
  if (erases) offered.add("delete");
  const offers = (p: CloudPage) => offered.has(p);
  const shown: CloudPage = offered.has(page) ? page : "sync";

  // Each page is drawn on its first visit and kept, hidden, after.
  const [visited, setVisited] = useState<Set<CloudPage>>(() => new Set([shown]));
  useEffect(() => {
    setVisited((v) => (v.has(shown) ? v : new Set(v).add(shown)));
  }, [shown]);
  // In a narrow window the rail is a row that scrolls (App.css): the page
  // shown is kept in sight on it, whatever opened that page and however the
  // window is sized. Observing measures once at the start.
  const rail = useRef<HTMLElement>(null);
  const railed = cloud !== null;
  useEffect(() => {
    const nav = rail.current;
    if (!railed || !nav) return;
    const sized = new ResizeObserver(() => nav.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    sized.observe(nav);
    return () => sized.disconnect();
  }, [shown, railed]);
  const go = (p: CloudPage) => {
    if (held) return;
    // The rail leads to the list, also from a service's own page.
    if (p === "integrations") onIntegration(null);
    if (p === "agents") onAgent(null);
    onPage(p);
  };

  // Who has access and how: asked of the domain once one of its three pages
  // is opened, and held here, since their heads have what they lead with.
  const accessRoot = cloudRoot !== null && (["people", "devices", "agents"] as const).some((p) => p === shown || visited.has(p)) ? cloudRoot : null;
  const people = usePeople(access, accessRoot);
  const agents = useAgents(access, accessRoot !== null && cloud !== null && mayOn(cloud, "agents.own") ? accessRoot : null, webhook?.id ?? null);
  const adding = useDeviceAdding(access, accessRoot);
  const [invite, setInvite] = useState<InviteDraft | null>(null);
  const [devicesAt, setDevicesAt] = useState<ListAt>(YOURS);
  const [agentsAt, setAgentsAt] = useState<ListAt>(YOURS);

  const domainName = cloud?.domain ?? "";
  const named = cloud?.name ?? "";
  const HEADS: Record<CloudPage, { title: string; lede: string | null; action?: ReactNode }> = {
    sync: { title: "Sync", lede: `How this ${device} keeps in step with ${domainName}, and who else is here now.` },
    pages: { title: "Published pages", lede: `Every page on ${domainName} that you can open.` },
    history: { title: "Version history", lede: "How far back documents keep their versions, on this Mac and in the cloud." },
    notify: { title: "Notifications", lede: "Who hears of mentions and shares, and how." },
    integrations: { title: "Integrations", lede: integrationsLede(cloud?.name ?? "") },
    people: {
      title: "People",
      lede: peopleLede(named),
      action: people.people && may(people.people, "people.invite") && !invite && (
        <button className="modal-btn is-primary" data-testid="invite-open" onClick={() => setInvite(NEW_INVITE)}>
          Invite someone
        </button>
      ),
    },
    devices: {
      title: "Devices",
      lede: devicesLede(named),
      action: people.people && !adding.minted && (
        <button className="modal-btn is-primary" data-testid="device-add" disabled={adding.busy} onClick={() => void adding.add()}>
          {adding.busy ? "Making a line…" : "Add a device"}
        </button>
      ),
    },
    agents: {
      title: "Agents",
      lede: agentsLede(named),
      action: agents.lists && (
        <button className="modal-btn is-primary" data-testid="agent-open" onClick={() => onAgent({ page: "new" })}>
          Add an agent
        </button>
      ),
    },
    usage: { title: "Cloudflare usage", lede: "What the Cloudflare account used against its plan: requests, database and file storage, day by day." },
    drive: { title: STORAGE_TITLE, lede: "What the Drive holds, its limits, and the lock that keeps its files safe." },
    worker: { title: "Worker", lede: `The program ${domainName} runs on Cloudflare, and its updates.` },
    delete: { title: `Delete everything on ${domainName}`, lede: null },
  };

  let body: ReactNode;
  let title: string;
  if (tornDown) {
    title = "Tear down";
    body = (
      <div className="cloud-body">
        <TearDown done={tornDown} copied={copied === "teardown"} onCopy={(t) => void copy("teardown", t)} onClose={onClose} />
      </div>
    );
  } else if (!cloud) {
    title = "Cloud";
    body = (
      <div className="cloud-body">
        <p className="cloud-intro">
          A workspace is a folder of notes shared with the people you invite: its Library is everyone’s, and My files is
          only yours until you share a folder or a note from it. Each person works on a copy on their own Mac, and the
          copies stay in step. It lives at a domain of your own — one Cloudflare Worker, one bucket and one database on
          your account, set up by an agent from a prompt this app writes — and publishing a note from it is one click.
        </p>
        <div className="cloud-doors">
          <button className="modal-btn is-primary" data-testid="join-with-invite" onClick={onRedeem}>
            Join a workspace
          </button>
          <button className="modal-btn" data-testid="connect-domain" disabled={!root} onClick={onConnect}>
            Create a workspace
          </button>
          <button className="modal-btn" data-testid="recover-domain" onClick={onRecover}>
            Recover with your Cloudflare account
          </button>
        </div>
        {!root && <p className="cloud-hint">Open a folder first to create a workspace from it.</p>}
        <p className="cloud-hint">
          Joining takes one line: the invite somebody sent you, or — for a workspace you are already in — the line
          another device of yours makes under Devices → Add a device. Creating one turns the open folder into a
          workspace you can invite people to. The third door is the way back in for whoever controls a workspace’s
          Cloudflare account, when every device is gone.
        </p>
      </div>
    );
  } else {
    const c = cloud;
    const head = HEADS[shown];
    title = head.title;
    const clip = (key: string, text: string) => void copy(key, text);
    const pageOf = (p: CloudPage, node: ReactNode) =>
      visited.has(p) || shown === p ? (
        <section key={p} className="cloud-page-body" data-page={p} hidden={shown !== p}>
          {node}
        </section>
      ) : null;
    body = (
      <div className="cloud-window-grid">
        <nav className="cloud-rail" ref={rail} aria-label="Cloud pages" data-testid="cloud-rail">
          <div className="cloud-rail-head">
            <span className="ws-tile cloud-rail-tile" aria-hidden>
              {(c.name.trim().charAt(0) || "?").toUpperCase()}
            </span>
            <span className="cloud-rail-names">
              <span className="cloud-head-name">{c.name}</span>
              <button className="cloud-head-domain" onClick={() => onOpenExternal(c.endpoint)} title={c.endpoint}>
                {c.domain}
              </button>
            </span>
          </div>
          {groups.map((g, gi) => (
            <div className="cloud-rail-group" key={g.label ?? gi}>
              {g.label && <div className="cloud-rail-label">{g.label}</div>}
              {g.items.map((it) => (
                <button
                  key={it.page}
                  className={`cloud-rail-item${shown === it.page ? " is-active" : ""}`}
                  aria-current={shown === it.page ? "page" : undefined}
                  data-testid={`cloud-page-${it.page}`}
                  disabled={held && shown !== it.page}
                  onClick={() => go(it.page)}
                >
                  <PageIcon page={it.page} />
                  <span className="cloud-rail-text">{it.label}</span>
                  {it.badge}
                </button>
              ))}
            </div>
          ))}
          {erases && (
            <button
              className={`cloud-rail-item cloud-rail-danger${shown === "delete" ? " is-active" : ""}`}
              aria-current={shown === "delete" ? "page" : undefined}
              data-testid="cloud-page-delete"
              disabled={held && shown !== "delete"}
              onClick={() => go("delete")}
            >
              <PageIcon page="delete" />
              <span className="cloud-rail-text">Delete everything</span>
            </button>
          )}
        </nav>
        <div className="cloud-page">
          <div className="cloud-page-head">
            {shown === "integrations" && integration ? (
              <IntegrationHead at={integration} held={connections} onAt={onIntegration} />
            ) : shown === "agents" && webhook ? (
              <WebhookHead at={webhook} held={called} onAt={onWebhook} />
            ) : shown === "agents" && agent && agent.page !== "webhook" ? (
              <AgentHead at={agent} held={agents} people={people} onAt={onAgent} />
            ) : (
              <>
                <div className="cloud-page-words">
                  <h2 className="cloud-page-title" data-testid="cloud-page-title">
                    {head.title}
                  </h2>
                  {head.lede && (
                    <p className="cloud-hint" data-testid="cloud-page-lede">
                      {head.lede}
                    </p>
                  )}
                </div>
                {head.action}
              </>
            )}
            <button className="modal-close" onClick={onClose} aria-label="Close" disabled={held}>
              <CloseIcon />
            </button>
          </div>
          <div className="cloud-page-scroll">
            {pageOf(
              "sync",
              <CloudSync
                cloud={c}
                pendingDeletePaths={pendingDeletePaths}
                pendingAdds={pendingAdds}
                workerAnswer={workerAnswer}
                offers={offers}
                onPage={go}
                onOpenExternal={onOpenExternal}
              />,
            )}
            {pageOf("pages", <PublishedPages cloud={c} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />)}
            {versions &&
              pageOf(
                "history",
                <>
                  <p className="cloud-hint" data-testid="versions-line">
                    {versionsLine(c)}
                  </p>
                  {onWorkspaceHistory && (
                    <div className="cloud-actions">
                      <button className="modal-btn" data-testid="cloud-workspace-history" onClick={onWorkspaceHistory}>
                        Open Library history
                      </button>
                      <span className="cloud-hint">Every change to Library, by whom and when.</span>
                    </div>
                  )}
                  <VersionsBody store={versions.store} root={c.root} statuses={versions.statuses} cloud={c} />
                </>,
              )}
            {pageOf("notify", <CloudNotify cloud={c} banners={banners} onToggleBanners={onToggleBanners} />)}
            {integrations &&
              pageOf(
                "integrations",
                <CloudIntegrations
                  integrations={integrations}
                  cloud={c}
                  held={connections}
                  at={integration}
                  onAt={onIntegration}
                  showing={shown === "integrations"}
                  copy={(k, t) => void copy(k, t)}
                  copied={copied}
                  onOpenExternal={onOpenExternal}
                  onOpenLink={onOpenLink}
                />,
              )}
            {access &&
              pageOf(
                "people",
                <CloudPeople
                  access={access}
                  root={c.root}
                  name={c.name}
                  domain={c.domain}
                  held={people}
                  draft={invite}
                  onDraft={setInvite}
                  toSend={(line) => inviteToSend(line, c)}
                  agentsOf={(id) => agents.lists?.agents.filter((a) => a.memberId === id).length ?? 0}
                  onDevices={(person) => {
                    setDevicesAt({ whose: "others", person });
                    go("devices");
                  }}
                  onAgents={(person) => {
                    setAgentsAt({ whose: "others", person });
                    go("agents");
                  }}
                  copy={clip}
                  copied={copied}
                />,
              )}
            {access &&
              pageOf(
                "devices",
                <CloudDevices
                  access={access}
                  root={c.root}
                  name={c.name}
                  domain={c.domain}
                  browserAt={browserAddress(c)}
                  held={people}
                  adding={adding}
                  at={devicesAt}
                  onAt={setDevicesAt}
                  copy={clip}
                  copied={copied}
                />,
              )}
            {access && !webhook &&
              pageOf(
                "agents",
                <CloudAgents
                  access={access}
                  root={c.root}
                  domain={c.domain}
                  held={agents}
                  people={people}
                  at={agent?.page === "webhook" ? null : agent}
                  onAt={onAgent}
                  list={agentsAt}
                  onList={setAgentsAt}
                  webhooks={webhooks != null}
                  copy={clip}
                  copied={copied}
                />,
              )}
            {webhooks && webhook && (
              <section className="cloud-page-body" data-page="webhook" key={webhook.id} hidden={shown !== "agents"}>
                <CloudWebhook
                  webhooks={webhooks}
                  cloud={c}
                  held={called}
                  at={webhook}
                  onAt={onWebhook}
                  showing={shown === "agents"}
                  copy={(k, t) => void copy(k, t)}
                  copied={copied}
                  onOpenExternal={onOpenExternal}
                  onOpenLink={onOpenLink}
                />
              </section>
            )}
            {usage && pageOf("usage", <UsageView usage={usage} cloud={c} onDrive={offered.has("drive") ? () => go("drive") : null} />)}
            {pageOf(
              "drive",
              <DriveCloud root={c.root} meId={c.meId} heard={c.usage.plan != null} endpoint={c.endpoint} onUsage={offered.has("usage") ? () => go("usage") : null} />,
            )}
            {worker &&
              pageOf(
                "worker",
                <WorkerUpdate
                  worker={worker}
                  cloud={c}
                  answer={workerAnswer}
                  answerError={workerError}
                  onAnswer={setWorkerAnswer}
                  onHold={onHoldWorker}
                  onOpenExternal={onOpenExternal}
                />,
              )}
            {pageOf("delete", <CloudDelete cloud={c} onHold={onHoldWipe} onTornDown={setTornDown} />)}
          </div>
        </div>
      </div>
    );
  }

  const paged = cloud != null && !tornDown;
  return (
    <div className="modal-overlay">
      <div
        ref={cardRef}
        className={`modal cloud-modal${paged ? " cloud-window" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={paged ? "Cloud" : title}
        data-testid="cloud-window"
        tabIndex={-1}
      >
        {!paged && (
          <div className="modal-header">
            <div className="modal-title">{title}</div>
            <button className="modal-close" onClick={onClose} aria-label="Close" disabled={held}>
              <CloseIcon />
            </button>
          </div>
        )}
        {body}
      </div>
    </div>
  );
}
