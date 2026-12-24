import { useCallback, useEffect, useMemo, useState } from "react";
import type { ArtistProfile, SecondSinger } from "../shared/local-artist";
import type { ArtistDefaults } from "../shared/schemas";
import { localMusicians, useStudio, useStudioRequest } from "./context";
import { useCenterQuery } from "./use-center-query";

type WorkflowArtist = {
  id: string;
  name: string;
  revision: number;
  accountId?: string;
  defaults?: ArtistDefaults;
  profile?: ArtistProfile;
  secondSinger?: SecondSinger;
  promptTemplateId?: string | null;
  lyricStyleId?: string | null;
};

export function usePlanWorkflowArtists(enabled: boolean, accountId: string | undefined, artistId: string) {
  const { data } = useStudio();
  const request = useStudioRequest();
  const readRoster = useCallback((): Promise<WorkflowArtist[]> =>
    request("accountLocalArtist.list", accountId ? { accountId } : {}), [request, accountId]);
  const readArtist = useMemo(() => enabled && artistId
    ? (): Promise<WorkflowArtist | null> => request("accountLocalArtist.read", { id: artistId })
    : null, [request, enabled, artistId]);
  const roster = useCenterQuery(enabled ? readRoster : null, {
    key: `planWorkflow.artistRoster:${data.mode}:${accountId ?? ""}`, interval: 0,
  });
  // The active selection gets fresh verification even when the same artist is reselected.
  const artist = useCenterQuery(readArtist, { keepErrorUntilSuccess: true });
  const [lastRead, setLastRead] = useState<{ mode: string; id: string; row: WorkflowArtist | null }>();
  const row = artist.value;
  useEffect(() => {
    if (row !== undefined) setLastRead({ mode: data.mode, id: artistId, row });
  }, [artistId, data.mode, row]);

  // Keep the confirmed account visible when clearing and reselecting a moved artist.
  const observed = row !== undefined ? { id: artistId, row } : lastRead?.mode === data.mode ? lastRead : undefined;
  const choices: WorkflowArtist[] = roster.value ?? localMusicians(data);
  const updatedChoices = choices.flatMap(choice => {
    if (choice.id !== observed?.id) return [choice];
    if (!observed.row) return [];
    return [observed.row.revision >= choice.revision ? observed.row : choice];
  });
  if (row && !updatedChoices.some(choice => choice.id === row.id)) updatedChoices.push(row);
  return {
    choices: updatedChoices,
    selected: row === undefined ? updatedChoices.find(choice => choice.id === artistId) : row,
    checked: row !== undefined,
    verified: !!row && !artist.error,
    error: artist.error,
    refreshArtist: artist.refresh,
    refreshRoster: roster.refresh,
  };
}
