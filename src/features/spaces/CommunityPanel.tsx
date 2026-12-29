import { useEffect, useState } from "react";
import { api, ApiError } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button } from "@/ui";
import {
  CollectionPicker,
  CommunityFields,
  defaults,
  inputStyle,
  RightsFields,
  type Rights,
} from "./CommunityFields";
type S = components["schemas"];
export function CommunityPanel({
  space,
  members,
  revision,
  refresh,
  save,
}: {
  space: S["Space"];
  members: S["Member"][];
  revision: string;
  refresh: () => void;
  save: (space: S["Space"]) => void;
}) {
  const [draft, change] = useState(space.community ?? defaults);
  const [confirmed, confirm] = useState(false);
  const [selected, set] = useState<string[]>([]);
  const [target, choose] = useState(""),
    [message, tell] = useState(""),
    [busy, wait] = useState(false);
  const [permissions, grant] = useState<Rights>(draft.defaults);
  const [records, load] = useState<S["ModerationRecord"][]>([]);
  const [reason, write] = useState("");
  const params = { path: { spaceId: space.id } };
  const owner = space.my_membership.is_owner;
  const publishing = draft.public && !space.community?.public;
  const link = space.community?.public
    ? location.origin + "/s/" + space.community.slug
    : "";
  const others = members.filter(
    (m) => m.profile.id !== space.my_membership.profile.id,
  );
  useEffect(() => {
    if (!owner || !space.community) return;
    const ctrl = new AbortController();
    void api
      .GET("/spaces/{spaceId}/moderation", { params, signal: ctrl.signal })
      .then((r) => {
        if (!ctrl.signal.aborted) load(r.data ?? []);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) tell("Could not load reports.");
      });
    return () => ctrl.abort();
  }, [owner, space.id, space.community, revision]);
  async function run(fn: () => Promise<void>, success = "Saved") {
    if (busy) return;
    tell("");
    wait(true);
    try {
      await fn();
      refresh();
      tell(success);
    } catch (e) {
      tell(e instanceof ApiError ? e.message : "Could not save. Please retry.");
    } finally {
      wait(false);
    }
  }
  function moderate(
    action: S["Moderate"]["action"],
    id = target,
    rights?: Rights,
  ) {
    if (
      action === "ban" &&
      !window.confirm(
        "Remove this member and prevent rejoining, even by invitation?",
      )
    )
      return;
    void run(async () => {
      await api.POST("/spaces/{spaceId}/moderate", {
        params,
        body: { action, target: id, permissions: rights },
      });
      if (action === "ban" || action === "unban") choose("");
      if (action === "dismiss" || action === "unban")
        load((prev) =>
          prev.filter(
            (r) => r.target !== id || r.banned !== (action === "unban"),
          ),
        );
    });
  }
  return (
    <div className="mb-5 grid gap-3 rounded-xl border border-line bg-surface p-4 text-sm">
      {link && (
        <div className="flex items-center gap-2">
          <a className="min-w-0 truncate text-accent underline" href={link}>
            {link}
          </a>
          <Button
            size="sm"
            className="shrink-0"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                tell("Link copied");
              } catch {
                window.prompt("Copy space link", link);
              }
            }}
          >
            Copy link
          </Button>
        </div>
      )}
      {space.community?.public && (
        <div className="grid gap-2">
          <p className="text-xs text-muted">
            {space.community.social_paused
              ? "The owner has paused member communication."
              : "You can enter and read immediately. After one day, save a page or check off a chapter to earn enabled chat and reactions. Voice and shared tools need individual approval."}
          </p>
          {owner && (
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const community = space.community!;
                  const { data } = await api.PATCH(
                    "/spaces/{spaceId}/community",
                    {
                      params,
                      body: {
                        revision,
                        confirm_public: false,
                        community: {
                          ...community,
                          social_paused: !community.social_paused,
                        },
                      },
                    },
                  );
                  if (data) {
                    save(data);
                    change(data.community ?? defaults);
                  }
                })
              }
            >
              {space.community.social_paused
                ? "Resume member communication"
                : "Pause member communication"}
            </Button>
          )}
        </div>
      )}
      {owner && (
        <details>
          <summary className="cursor-pointer py-1 font-medium">
            Visibility and room permissions
          </summary>
          <div className="mt-3 grid gap-3">
            <CommunityFields value={draft} onChange={change} manage />
            {publishing && (
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => confirm(e.target.checked)}
                />{" "}
                I understand that anyone who joins will have access to existing
                shared PDFs and room content.
              </label>
            )}
            {!draft.public && space.community?.public && (
              <p>
                Existing members will keep access. New members will need an
                invitation.
              </p>
            )}
            <Button
              disabled={
                busy ||
                (!draft.public && !space.community) ||
                (publishing && !confirmed)
              }
              onClick={() =>
                run(async () => {
                  const { data } = await api.PATCH(
                    "/spaces/{spaceId}/community",
                    {
                      params,
                      body: {
                        community: draft,
                        revision,
                        confirm_public: confirmed,
                      },
                    },
                  );
                  if (data) {
                    save(data);
                    change(data.community ?? defaults);
                    confirm(false);
                  }
                })
              }
            >
              Save space settings
            </Button>
          </div>
        </details>
      )}
      {space.my_membership.flags.can_add_books && (
        <details>
          <summary className="cursor-pointer py-1 font-medium">
            Add open books
          </summary>
          <CollectionPicker selected={selected} onChange={set} />
          <Button
            disabled={busy || !selected.length}
            className="mt-2"
            onClick={() =>
              run(async () => {
                await api.POST("/spaces/{spaceId}/open-books", {
                  params,
                  body: { open_books: selected },
                });
              }, "Collection added. Books already on the shelf were skipped.")
            }
          >
            Add selected books
          </Button>
        </details>
      )}
      {space.community && (
        <details>
          <summary className="cursor-pointer py-1 font-medium">
            {owner
              ? "Moderation and member permissions"
              : "Report a member or this space"}
          </summary>
          <div className="mt-3 grid gap-3">
            <select
              className={inputStyle}
              aria-label="Choose member"
              value={target}
              onChange={(e) => {
                choose(e.target.value);
                grant(
                  others.find((m) => m.profile.id === e.target.value)
                    ?.permissions ?? draft.defaults,
                );
              }}
            >
              <option value="">{owner ? "Choose member" : "This space"}</option>
              {others.map((m) => (
                <option key={m.profile.id} value={m.profile.id}>
                  {m.profile.display_name}
                </option>
              ))}
            </select>
            {owner ? (
              <>
                {target && (
                  <>
                    <RightsFields value={permissions} onChange={grant} />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={busy}
                        onClick={() =>
                          moderate("permissions", target, permissions)
                        }
                      >
                        Save permissions
                      </Button>
                      <Button
                        disabled={busy}
                        onClick={() => {
                          grant(draft.defaults);
                          moderate("permissions");
                        }}
                      >
                        Use defaults
                      </Button>
                      {space.community.public && (
                        <Button
                          disabled={busy}
                          onClick={() => {
                            const none = {
                              chat: false,
                              emotes: false,
                              board: false,
                              radio: false,
                              mic: false,
                              camera: false,
                            };
                            grant(none);
                            moderate("permissions", target, none);
                          }}
                        >
                          Revoke social access
                        </Button>
                      )}
                      <Button disabled={busy} onClick={() => moderate("ban")}>
                        Ban member
                      </Button>
                    </div>
                  </>
                )}
                {records.map((r, i) => (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-2"
                    key={i}
                  >
                    <span className="wrap-anywhere">
                      {r.name} · {r.banned ? "Banned" : r.reason}
                    </span>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        moderate(r.banned ? "unban" : "dismiss", r.target)
                      }
                    >
                      {r.banned ? "Unban" : "Dismiss reports"}
                    </Button>
                  </div>
                ))}
              </>
            ) : (
              <>
                <textarea
                  className={inputStyle}
                  placeholder="What happened?"
                  aria-label="Report details"
                  maxLength={500}
                  value={reason}
                  onChange={(e) => write(e.target.value)}
                />
                <p className="text-xs text-muted">
                  Space reports are saved for site administrators. Member
                  reports are also visible to the space owner.
                </p>
                <Button
                  disabled={!reason.trim() || busy}
                  onClick={() =>
                    run(async () => {
                      await api.POST("/spaces/{spaceId}/report", {
                        params,
                        body: { target, reason },
                      });
                      write("");
                    }, "Report received")
                  }
                >
                  Send report
                </Button>
              </>
            )}
          </div>
        </details>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
