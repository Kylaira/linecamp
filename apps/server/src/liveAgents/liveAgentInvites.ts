/** Enough for a whole team, and a limit for an invite that ends up in the wrong hands. */
const MAX_JOINS = 25;

interface Invite<Caller> {
  readonly id: string;
  /** Who made it. The invite works only while they may still make one. */
  readonly caller: Caller;
  readonly roomId: string;
  readonly expiresAt: string;
  readonly joined: Set<string>;
}

/**
 * Open invites, by the hash of their code. They live for an hour, so they stay in memory, and a
 * restart of the server ends them early.
 */
export const makeLiveAgentInvites = <Caller>() => {
  const invites = new Map<string, Invite<Caller>>();
  const dropExpired = (now: string) => {
    for (const [hash, invite] of invites) if (invite.expiresAt <= now) invites.delete(hash);
  };
  return {
    add: (hash: string, invite: Omit<Invite<Caller>, "joined">, now: string) => {
      dropExpired(now);
      invites.set(hash, { ...invite, joined: new Set() });
    },
    find: (hash: string, now: string) => {
      const invite = invites.get(hash);
      return invite && invite.expiresAt > now ? invite : undefined;
    },
    accepts: (invite: Invite<Caller>, profileId: string) =>
      invite.joined.has(profileId) || invite.joined.size < MAX_JOINS,
    /** Ends the room's other open invites too: nobody can see or end those any more. */
    end: (id: string) => {
      const ended = [...invites.values()].find((invite) => invite.id === id);
      for (const [hash, { roomId }] of invites) if (roomId === ended?.roomId) invites.delete(hash);
    },
    /** Ends every invite the agent came in with, so that it cannot come straight back. */
    endUsedBy: (profileId: string) => {
      for (const [hash, invite] of invites) if (invite.joined.has(profileId)) invites.delete(hash);
    },
    /** The newest invite an agent came in with. */
    usedBy: (profileId: string) =>
      [...invites.values()].findLast((invite) => invite.joined.has(profileId))?.id,
  };
};

/** One line that is easy to read in a room and to write after an @. */
export const invitedName = (name: string | undefined, host: string) =>
  [name ?? "", host.split(".")[0]!]
    .map((text) =>
      text
        .replaceAll(/[\p{C}\s@]+/gu, " ")
        .trim()
        .slice(0, 60)
        .trim(),
    )
    .find(Boolean) ?? "Agent";

/** The name itself, or with the first number that makes it unlike every other name. */
export const freeName = (name: string, taken: ReadonlyArray<string>) => {
  const used = new Set(taken.map((other) => other.toLowerCase()));
  let candidate = name;
  for (let number = 2; used.has(candidate.toLowerCase()); number++) candidate = `${name} ${number}`;
  return candidate;
};
