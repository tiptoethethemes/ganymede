import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { AxiosInstance } from "axios";
import dayjs from "dayjs";
import { LastPlaybackResponse, useGetLastPlaybackVideos } from "@/app/hooks/usePlayback";
import { useFetchVideosFilter, Video, VideoOrder, VideoSortBy, VideoType } from "@/app/hooks/useVideos";
import { ArchiveStatus } from "@/app/util/archiveStatus";

// Shared query parameters so the home page sections reuse one cached request each.
export const CONTINUE_WATCHING_FETCH = 13; // 1 for the resume hero + 12 in the row
export const THIS_WEEK_DAYS = 7;
const THIS_WEEK_FETCH = 100;
export const FULL_STREAM_TYPES = [VideoType.Archive, VideoType.Live];

export const useContinueWatching = (axiosPrivate: AxiosInstance) =>
  useGetLastPlaybackVideos(axiosPrivate, CONTINUE_WATCHING_FETCH);

// Reads the continue watching cache without fetching, so public sections can
// de-duplicate against it without calling an authenticated endpoint.
export const useCachedContinueWatchingIds = (): Set<string> => {
  const { data } = useQuery<LastPlaybackResponse>({
    queryKey: ["playback-videos", CONTINUE_WATCHING_FETCH],
    enabled: false,
  });
  return useMemo(() => new Set(data?.data?.map((item) => item.vod.id) ?? []), [data]);
};

// Newest completed full stream per channel, streamed within the last week.
export const useThisWeekVideos = () => {
  const query = useFetchVideosFilter({
    limit: THIS_WEEK_FETCH,
    offset: 0,
    types: FULL_STREAM_TYPES,
    statuses: [ArchiveStatus.Completed],
    sort_by: VideoSortBy.Date,
    order: VideoOrder.Desc,
  });

  const videos = useMemo<Video[]>(() => {
    const cutoff = dayjs().subtract(THIS_WEEK_DAYS, "day");
    const seenChannels = new Set<string>();
    const result: Video[] = [];
    for (const video of query.data?.data ?? []) {
      if (dayjs(video.streamed_at).isBefore(cutoff)) continue;
      const channelId = video.edges?.channel?.id ?? video.id;
      if (seenChannels.has(channelId)) continue;
      seenChannels.add(channelId);
      result.push(video);
    }
    return result;
  }, [query.data]);

  return { ...query, videos };
};

// "4h 25m" / "38m" style compact duration.
export const compactDuration = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${Math.max(minutes, 1)}m`;
};
