import { ActionIcon, Group, Text, Tooltip } from "@mantine/core";
import { IconCheck, IconX } from "@tabler/icons-react";
import { showNotification } from "@mantine/notifications";
import { useTranslations } from "next-intl";
import { useAxiosPrivate } from "@/app/hooks/useAxios";
import { useDeletePlayback, useMarkVideoAsWatched } from "@/app/hooks/usePlayback";
import VideoCard from "../videos/Card";
import HomeSection from "./Section";
import VideoRow from "./VideoRow";
import { compactDuration, useContinueWatching } from "./homeQueries";

// Everything after the first in-progress video (that one is the resume hero).
const ContinueWatching = () => {
  const axiosPrivate = useAxiosPrivate();
  const t = useTranslations("HomePage");
  const tErr = useTranslations("LandingContinueWatchingComponent");

  const { data, isPending, isError } = useContinueWatching(axiosPrivate);
  const markWatched = useMarkVideoAsWatched();
  const removePlayback = useDeletePlayback();

  if (isPending) return null;
  if (isError) return <Text c="red">{tErr("error")}</Text>;

  const items = (data?.data ?? []).slice(1);
  if (items.length === 0) return null;

  const handleMarkWatched = async (videoId: string) => {
    try {
      await markWatched.mutateAsync({ axiosPrivate, videoId });
      showNotification({ message: t("markedWatched") });
    } catch {
      showNotification({ message: t("actionError"), color: "red" });
    }
  };

  const handleRemove = async (videoId: string) => {
    try {
      await removePlayback.mutateAsync({ axiosPrivate, videoId });
      showNotification({ message: t("removedFromContinueWatching") });
    } catch {
      showNotification({ message: t("actionError"), color: "red" });
    }
  };

  return (
    <HomeSection title={t("continueWatching")}>
      <VideoRow
        items={items.map(({ vod, playback }) => ({
          key: vod.id,
          node: (
            <div>
              <VideoCard video={vod} showProgress showChannel showMenu />
              <Group justify="space-between" px={5} wrap="nowrap">
                <Text size="xs" c="dimmed">
                  {t("timeLeft", { time: compactDuration(vod.duration - playback.time) })}
                </Text>
                <Group gap={4} wrap="nowrap">
                  <Tooltip label={t("markWatched")}>
                    <ActionIcon variant="subtle" color="gray" size="sm" aria-label={t("markWatched")} onClick={() => handleMarkWatched(vod.id)}>
                      <IconCheck size={16} />
                    </ActionIcon>
                  </Tooltip>
                  <Tooltip label={t("removeFromContinueWatching")}>
                    <ActionIcon variant="subtle" color="gray" size="sm" aria-label={t("removeFromContinueWatching")} onClick={() => handleRemove(vod.id)}>
                      <IconX size={16} />
                    </ActionIcon>
                  </Tooltip>
                </Group>
              </Group>
            </div>
          ),
        }))}
      />
    </HomeSection>
  );
};

export default ContinueWatching;
