import { Avatar, Box, Button, Card, Grid, Group, Image, Progress, Stack, Text, Title } from "@mantine/core";
import { IconPlayerPlayFilled } from "@tabler/icons-react";
import Link from "next/link";
import dayjs from "dayjs";
import { useTranslations } from "next-intl";
import { useAxiosPrivate } from "@/app/hooks/useAxios";
import { durationToTime, mediaSrc } from "@/app/util/util";
import { compactDuration, useContinueWatching } from "./homeQueries";

// Big "pick up where you left off" card for the most recently watched video.
const ResumeHero = () => {
  const t = useTranslations("HomePage");
  const axiosPrivate = useAxiosPrivate();
  const { data } = useContinueWatching(axiosPrivate);

  const item = data?.data?.[0];
  if (!item) return null;

  const { vod, playback } = item;
  const position = Math.min(playback.time, vod.duration);
  const progress = vod.duration > 0 ? (position / vod.duration) * 100 : 0;
  const remaining = vod.duration - position;
  const href = `/videos/${vod.id}`;

  return (
    <Card withBorder radius="md" padding={0} mb="xl">
      <Grid gap={0} align="stretch">
        <Grid.Col span={{ base: 12, sm: 6, lg: 5 }}>
          <Link href={href} aria-label={vod.title}>
            <Box pos="relative">
              <Image
                src={mediaSrc(vod.web_thumbnail_path)}
                fallbackSrc="/images/ganymede-thumbnail.webp"
                alt={vod.title}
                style={{ aspectRatio: "16 / 9", objectFit: "cover" }}
              />
              <Progress value={progress} color="violet" size="sm" radius={0} pos="absolute" bottom={0} left={0} right={0} />
            </Box>
          </Link>
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 6, lg: 7 }}>
          <Stack p="md" gap="xs" h="100%" justify="center">
            <Text size="xs" tt="uppercase" fw={700} c="dimmed">
              {t("resumeEyebrow")}
            </Text>
            <Title order={3} lineClamp={2}>
              {vod.title}
            </Title>
            <Group gap="xs">
              <Avatar src={mediaSrc(vod.edges.channel.image_path)} size={24} radius="xl" />
              <Text size="sm" component={Link} href={`/channels/${vod.edges.channel.name}`}>
                {vod.edges.channel.display_name}
              </Text>
              <Text size="sm" c="dimmed">
                · {dayjs(vod.streamed_at).format("MMM D")}
              </Text>
            </Group>
            <Text size="sm" c="dimmed">
              {durationToTime(Math.floor(position))} / {durationToTime(vod.duration)} ·{" "}
              {t("timeLeft", { time: compactDuration(remaining) })}
            </Text>
            <Group mt="xs">
              <Button component={Link} href={href} leftSection={<IconPlayerPlayFilled size={16} />}>
                {t("resumeButton", { time: durationToTime(Math.floor(position)) })}
              </Button>
            </Group>
          </Stack>
        </Grid.Col>
      </Grid>
    </Card>
  );
};

export default ResumeHero;
