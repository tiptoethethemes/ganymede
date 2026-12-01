import { Avatar, Badge, Group, Paper, SimpleGrid, Stack, Text } from "@mantine/core";
import Link from "next/link";
import dayjs from "dayjs";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useFetchVideosFilter, VideoType } from "@/app/hooks/useVideos";
import { ArchiveStatus } from "@/app/util/archiveStatus";
import { mediaSrc } from "@/app/util/util";
import { compactDuration } from "./homeQueries";

// Live archives currently recording. Renders nothing when there are none.
const RecordingNow = () => {
  const t = useTranslations("HomePage");
  const [now, setNow] = useState(() => dayjs());

  const { data } = useFetchVideosFilter({
    limit: 8,
    offset: 0,
    types: [VideoType.Live],
    statuses: [ArchiveStatus.Running],
  });

  useEffect(() => {
    const id = setInterval(() => setNow(dayjs()), 60_000);
    return () => clearInterval(id);
  }, []);

  const live = data?.data ?? [];
  if (live.length === 0) return null;

  return (
    <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="xs" mb="xl">
      {live.map((video) => (
        <Paper key={video.id} component={Link} href={`/videos/${video.id}`} withBorder radius="md" p="xs">
          <Group wrap="nowrap" gap="sm">
            <Avatar src={mediaSrc(video.edges.channel.image_path)} radius="xl" size={40} />
            <Stack gap={0} style={{ minWidth: 0, flex: 1 }}>
              <Group gap={6} wrap="nowrap">
                <Badge color="red" size="xs" variant="filled">
                  {t("liveBadge")}
                </Badge>
                <Text size="sm" fw={600} truncate>
                  {video.edges.channel.display_name}
                </Text>
              </Group>
              <Text size="xs" truncate>
                {video.title}
              </Text>
              <Text size="xs" c="dimmed">
                {t("recordingFor", { time: compactDuration(now.diff(dayjs(video.streamed_at), "second")) })}
              </Text>
            </Stack>
          </Group>
        </Paper>
      ))}
    </SimpleGrid>
  );
};

export default RecordingNow;
