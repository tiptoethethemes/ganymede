import { Text } from "@mantine/core";
import { useTranslations } from "next-intl";
import VideoCard from "../videos/Card";
import HomeSection from "./Section";
import VideoRow from "./VideoRow";
import { THIS_WEEK_DAYS, useThisWeekVideos } from "./homeQueries";

// Newest stream from each channel, limited to the last week.
const ThisWeek = () => {
  const t = useTranslations("HomePage");
  const { videos, isPending, isError } = useThisWeekVideos();

  if (isPending) return null;
  if (isError) return <Text c="red">{t("thisWeekError")}</Text>;
  if (videos.length === 0) return null;

  return (
    <HomeSection title={t("thisWeek", { days: THIS_WEEK_DAYS })} seeAllHref="/videos">
      <VideoRow
        items={videos.map((video) => ({
          key: video.id,
          node: <VideoCard video={video} showProgress showChannel showMenu />,
        }))}
      />
    </HomeSection>
  );
};

export default ThisWeek;
