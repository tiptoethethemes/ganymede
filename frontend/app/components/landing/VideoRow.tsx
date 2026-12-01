import { Carousel } from "@mantine/carousel";
import { useMantineTheme } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { ReactNode } from "react";

export type VideoRowItem = {
  key: string;
  node: ReactNode;
};

// Horizontal swipe row. On phones each card takes ~85% of the width so the next
// card peeks in; wider screens show 2–4 cards with arrow controls.
const VideoRow = ({ items }: { items: VideoRowItem[] }) => {
  const theme = useMantineTheme();
  const isMobile = useMediaQuery(`(max-width: ${theme.breakpoints.sm})`);
  const isMd = useMediaQuery(`(min-width: ${theme.breakpoints.md})`);
  const isLg = useMediaQuery(`(min-width: ${theme.breakpoints.lg})`);
  const visibleCards = isLg ? 4 : isMd ? 3 : 2;

  return (
    <Carousel
      slideSize={{ base: "85%", xs: "50%", md: "33.333333%", lg: "25%" }}
      slideGap="xs"
      withControls={!isMobile && items.length > visibleCards}
      withIndicators={false}
      controlSize={32}
      emblaOptions={{ align: "start", containScroll: "trimSnaps", dragFree: isMobile }}
    >
      {items.map((item) => (
        <Carousel.Slide key={item.key}>{item.node}</Carousel.Slide>
      ))}
    </Carousel>
  );
};

export default VideoRow;
