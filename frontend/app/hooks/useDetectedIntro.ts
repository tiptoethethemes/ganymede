import { useQuery } from "@tanstack/react-query";

interface IntroResult {
  version: number;
  speech_start: number | null;
}

// Reads the `<video>.intro.json` sidecar written by bin/intro-detector.py.
// Returns null when the video hasn't been analyzed or no speech was found.
export const useDetectedIntroStart = (url: string | null): number | null => {
  const { data } = useQuery({
    queryKey: ["intro-detection", url],
    enabled: !!url,
    retry: false,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<number | null> => {
      const response = await fetch(url as string, { signal, cache: "no-cache" });
      if (!response.ok) return null;
      const result = (await response.json()) as IntroResult;
      return typeof result.speech_start === "number" ? result.speech_start : null;
    },
  });
  return data ?? null;
};
