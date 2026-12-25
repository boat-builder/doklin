// The Cloud window's Devices page. A device is a Mac, an iPhone or a browser
// signed in as its person. Everybody adds their own, as many as they have,
// with a code that works once: pasted on the other device, it joins as them
// on a sign-in of its own, so any one device can be signed out without
// touching the rest. No token is ever shown or carried between two, and no
// device is special: the superadmin's are rows like anybody's.
//
// Yours is the list it opens on. An owner has a second one, other people's,
// under the person each is signed in as, to sign out; the superadmin's are
// theirs alone to sign out. As everywhere in the window, no `fetch` here: the
// backend makes every call, and the lists are its `people` answer. What the
// page says is src/accessPage.ts's. The iPhone has the same screen
// (ios/Doklin/DevicesView.swift): change both.

import { useCallback, useState } from "react";
import { byPerson, deviceKind, deviceLine, deviceName, loseEveryDevice, signOutText, signsOut } from "./accessPage";
import { AskingWho, type PeopleHeld } from "./CloudPeople";
import { AccessRow, Confirm, Icon, PersonHeading, WhoseLists, type ListAt } from "./cloudParts";
import { timeUntil, type CloudDevice, type CloudDeviceCode, type CloudMember } from "./cloud";
import { backend, type CloudAccess } from "./backend";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ---------- Adding one ---------- */

export type DeviceAdding = {
  /** The code just made: on screen once, and never again. */
  minted: CloudDeviceCode | null;
  busy: boolean;
  error: string | null;
  add: () => Promise<void>;
  done: () => void;
};

/** A line for another device of this person's: the head's button makes it,
 *  and the page shows it. */
export function useDeviceAdding(access: CloudAccess | undefined, root: string | null): DeviceAdding {
  const [minted, setMinted] = useState<CloudDeviceCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = useCallback(async () => {
    if (!access || root === null) return;
    setBusy(true);
    setError(null);
    try {
      // The one moment the code exists in the clear: nothing here writes it
      // down, and the domain kept only its sha256.
      setMinted(await access.deviceCode(root));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [access, root]);
  const done = useCallback(() => setMinted(null), []);
  return { minted, busy, error, add, done };
}

/* ---------- The page ---------- */

export default function CloudDevices({
  access,
  root,
  name,
  domain,
  browserAt,
  held,
  adding,
  at,
  onAt,
  copy,
  copied,
}: {
  access: CloudAccess;
  /** The connected workspace's folder: every command is keyed by it. */
  root: string;
  name: string;
  domain: string;
  /** Where the workspace opens in a browser, when the domain serves that. */
  browserAt: string | null;
  held: PeopleHeld;
  adding: DeviceAdding;
  /** Which list shows, and whose part of it was asked for. */
  at: ListAt;
  onAt: (at: ListAt) => void;
  copy: (key: string, text: string) => void;
  copied: string | null;
}) {
  const { people, load, now } = held;
  /** Which row is asking "are you sure". */
  const [asking, setAsking] = useState<string | null>(null);
  const { minted } = adding;

  if (!people) return <AskingWho held={held} domain={domain} />;

  const mine = people.devices.filter((d) => d.memberId === people.me);
  const others = byPerson(people, people.devices);
  const theirs = people.devices.length - mine.length;

  const row = (d: CloudDevice, person: CloudMember | null) => {
    const here = d.id === people.tokenId;
    return (
      <AccessRow
        key={d.id}
        testid={`device-${d.id}`}
        mark={<Icon name={deviceKind(d)} size={18} />}
        name={deviceName(d)}
        tag={here ? `this ${backend.device}` : null}
        line={deviceLine(d, now)}
        action={
          // Never this one: signing it out would delete the copy being looked
          // at. Disconnect, or a browser's own Sign out, is the way to leave
          // from here.
          !here && (person === null || signsOut(people, person)) ? (
            <button className="modal-btn" data-testid={`device-sign-out-${d.id}`} disabled={asking === d.id} onClick={() => setAsking(d.id)}>
              Sign out
            </button>
          ) : null
        }
        under={
          asking === d.id ? (
            <Confirm
              testid={`device-asked-${d.id}`}
              text={signOutText(name)}
              yes="Sign out"
              onNo={() => setAsking(null)}
              onYes={async () => {
                await access.revokeDevice(root, d.id);
                setAsking(null);
                await load();
              }}
            />
          ) : null
        }
      />
    );
  };

  return (
    <>
      {minted && (
        <div className="cloud-card cloud-card--ok" data-testid="minted-device">
          <div className="cloud-card-title">Paste this line on the other device</div>
          <pre className="cloud-code cloud-code--line" data-testid="device-line">
            {minted.blob}
          </pre>
          <p className="integ-note" data-testid="device-terms">
            On a Mac or an iPhone, open Doklin and choose Join a workspace.{browserAt && ` In a browser, open ${browserAt}.`} It works once, for {timeUntil(minted.expiresAt, now)}, and signs that
            device in as you.
          </p>
          <p className="integ-note">
            This is the only time it is shown: {domain} kept nothing but its fingerprint. Making another stops this one.
          </p>
          <div className="modal-buttons">
            <button className="modal-btn is-primary" data-testid="copy-device-line" onClick={() => copy("device-line", minted.blob)}>
              {copied === "device-line" ? "Copied ✓" : "Copy the line"}
            </button>
            <button
              className="modal-btn"
              data-testid="minted-device-done"
              onClick={() => {
                adding.done();
                // The device may have joined meanwhile.
                void load();
              }}
            >
              Done
            </button>
          </div>
        </div>
      )}
      {adding.error && <div className="modal-error">{adding.error}</div>}
      <WhoseLists what="Whose devices" at={at} onAt={onAt} counts={{ mine: mine.length, ...(theirs > 0 ? { others: theirs } : {}) }} testid="devices-whose">
        {(whose) =>
          whose === "mine" ? (
            <>
              <ul className="integ-rows access-list" data-testid="device-list">
                {mine.map((d) => row(d, null))}
              </ul>
              <section className="access-foot">
                <h3>If you lose every device</h3>
                <p className="integ-note" data-testid="lose-every-device">
                  {loseEveryDevice(people, domain)}
                </p>
              </section>
            </>
          ) : (
            others.map(({ person, things }) => (
              <section className="integ-section" key={person.id}>
                <PersonHeading person={person} asked={at.person === person.id} />
                <ul className="integ-rows access-list" data-testid={`devices-of-${person.id}`}>
                  {things.map((d) => row(d, person))}
                </ul>
              </section>
            ))
          )
        }
      </WhoseLists>
      {held.error && <div className="modal-error">{held.error}</div>}
    </>
  );
}
