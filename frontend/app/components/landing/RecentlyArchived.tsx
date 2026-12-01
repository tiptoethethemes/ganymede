import { Text } from "@mantine/core";
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useFetchVideosFilter, VideoOrder, VideoSortBy } from "@/app/hooks/useVideos";
import useSettingsStore from "@/app/store/useSettingsStore";
import { ArchiveStatus } from "@/app/util/archiveStatus";
import VideoCard from "../videos/Card";
import HomeSection from "./Section";
import VideoRow from "./VideoRow";
import { FULL_STREAM_TYPES, useCachedContinueWatchingIds, useThisWeekVideos } from "./homeQueries";

type Props = {
  count: number;
};

// Latest full streams added to Ganymede, minus anything already shown above.
const RecentlyArchived = ({ count }: Props) => {
  const t = useTranslations("HomePage");
  const tErr = useTranslations("LandingRecentlyArchivedComponent");
  const showProcessing = useSettingsStore((state) => state.showProcessingVideosInRecentlyArchived);

  const { data, isPending, isError } = useFetchVideosFilter({
    limit: count * 2,
    offset: 0,
    types: FULL_STREAM_TYPES,
    statuses: showProcessing ? undefined : [ArchiveStatus.Completed],
    sort_by: VideoSortBy.Created,
    order: VideoOrder.Desc,
  });

  const continueIds = useCachedContinueWatchingIds();
  const { videos: thisWeek } = useThisWeekVideos();

  const videos = useMemo(() => {
    const shown = new Set([...continueIds, ...thisWeek.map((v) => v.id)]);
    return (data?.data ?? []).filter((v) => !shown.has(v.id)).slice(0, count);
  }, [data, continueIds, thisWeek, count]);

  if (isPending) return null;
  if (isError) return <Text c="red">{tErr("error")}</Text>;
  if (videos.length === 0) return null;

  return (
    <HomeSection title={t("recentlyArchived")} seeAllHref="/videos?sort=created">
      <VideoRow
        items={videos.map((video) => ({
          key: video.id,
          node: <VideoCard video={video} showProgress showChannel showMenu />,
        }))}
      />
    </HomeSection>
  );
};

export default RecentlyArchived;
