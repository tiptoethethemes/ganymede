import { useQuery } from "@tanstack/react-query";

interface IntroResult {
  version: number;
  speech_start: number | null;
}

interface BreaksResult {
  version: number;
  breaks: [number, number][];
}

export interface BreakRange {
  start: number;
  end: number;
}

const sidecarQuery = {
  retry: false,
  staleTime: 10 * 60 * 1000,
  refetchOnWindowFocus: false,
} as const;

// Reads the `<video>.intro.json` sidecar written by bin/intro-detector.py.
// Returns null when the video hasn't been analyzed or no speech was found.
export const useDetectedIntroStart = (url: string | null): number | null => {
  const { data } = useQuery({
    ...sidecarQuery,
    queryKey: ["intro-detection", url],
    enabled: !!url,
    queryFn: async ({ signal }): Promise<number | null> => {
      const response = await fetch(url as string, { signal, cache: "no-cache" });
      if (!response.ok) return null;
      const result = (await response.json()) as IntroResult;
      return typeof result.speech_start === "number" ? result.speech_start : null;
    },
  });
  return data ?? null;
};

const NO_BREAKS: BreakRange[] = [];

// Reads the `<video>.breaks.json` sidecar: long stretches with no talking.
export const useDetectedBreaks = (url: string | null): BreakRange[] => {
  const { data } = useQuery({
    ...sidecarQuery,
    queryKey: ["break-detection", url],
    enabled: !!url,
    queryFn: async ({ signal }): Promise<BreakRange[]> => {
      const response = await fetch(url as string, { signal, cache: "no-cache" });
      if (!response.ok) return NO_BREAKS;
      const result = (await response.json()) as BreaksResult;
      if (!Array.isArray(result.breaks)) return NO_BREAKS;
      return result.breaks
        .filter((b) => Array.isArray(b) && Number.isFinite(b[0]) && Number.isFinite(b[1]) && b[1] > b[0])
        .map(([start, end]) => ({ start, end }));
    },
  });
  return data ?? NO_BREAKS;
};

// True once the `<video>.audio.m4a` copy for audio-only mode exists.
export const useAudioOnlyAvailable = (url: string | null): boolean => {
  const { data } = useQuery({
    ...sidecarQuery,
    queryKey: ["audio-only-copy", url],
    enabled: !!url,
    queryFn: async ({ signal }): Promise<boolean> => {
      const response = await fetch(url as string, { method: "HEAD", signal, cache: "no-cache" });
      return response.ok;
    },
  });
  return data ?? false;
};
