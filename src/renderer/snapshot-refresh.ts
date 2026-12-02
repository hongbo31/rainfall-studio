/** Coalesces full reads and uses a cheap revision probe for background polling. */
export function shouldPollWorkspaceSnapshot(page: string) {
  return page !== 'plans' && page !== 'publish';
}

export function createSnapshotRefresh<T>(
  read: () => Promise<T>,
  apply: (snapshot: T) => void,
  readRevision?: () => Promise<unknown>,
  snapshotRevision?: (snapshot: T) => unknown,
) {
  let active: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  let revisionCheck: Promise<void> | undefined;
  let checkAgain = false;
  let requested = 0;
  let appliedGeneration = 0;
  let previous: string | undefined;
  let lastRevision: unknown;

  function commit(snapshot: T, generation: number, force = false) {
    if (generation !== appliedGeneration) return;
    if (snapshotRevision) {
      const revision = snapshotRevision(snapshot);
      if (force || lastRevision === undefined || !Object.is(revision, lastRevision)) apply(snapshot);
      lastRevision = revision;
      return;
    }
    const serialized = JSON.stringify(snapshot);
    if (serialized !== previous) apply(snapshot);
    previous = serialized;
  }

  function start(force = false) {
    const revision = requested;
    const generation = appliedGeneration;
    const request = Promise.resolve().then(read).then(snapshot => {
      if (revision !== requested || generation !== appliedGeneration) return;
      commit(snapshot, generation, force);
    }).finally(() => { if (active === request) active = undefined; });
    active = request;
    return request;
  }

  function refresh() {
    requested++;
    if (queued) return queued;
    if (!active) return start(true);
    // A mutation can finish while an earlier snapshot is in flight. Read the latest state after it.
    queued = active.catch(() => undefined).then(() => {
      queued = undefined;
      return start(true);
    });
    return queued;
  }

  function poll() {
    if (!readRevision) return queued ?? active ?? refresh();
    if (revisionCheck) {
      checkAgain = true;
      return revisionCheck;
    }
    revisionCheck = (async () => {
      do {
        checkAgain = false;
        if (queued) await queued.catch(() => undefined);
        if (active) await active.catch(() => undefined);
        const current = await readRevision();
        if (lastRevision === undefined || !Object.is(current, lastRevision)) {
          if (active) await active.catch(() => undefined);
          if (queued) await queued.catch(() => undefined);
          const latest = await readRevision();
          if ((lastRevision === undefined || !Object.is(latest, lastRevision)) && !active && !queued)
            await start(false);
        }
      } while (checkAgain);
    })().finally(() => { revisionCheck = undefined; });
    return revisionCheck;
  }

  function accept(snapshot: T) {
    appliedGeneration++;
    commit(snapshot, appliedGeneration, true);
  }

  return { refresh, poll, accept };
}
