import { Anchor, Group, Title } from "@mantine/core";
import { IconChevronRight } from "@tabler/icons-react";
import Link from "next/link";
import { ReactNode } from "react";
import { useTranslations } from "next-intl";

type Props = {
  title: ReactNode;
  seeAllHref?: string;
  children: ReactNode;
};

const HomeSection = ({ title, seeAllHref, children }: Props) => {
  const t = useTranslations("HomePage");

  return (
    <section style={{ marginBottom: "var(--mantine-spacing-xl)" }}>
      <Group justify="space-between" align="center" mb="xs" wrap="nowrap">
        <Title order={3}>{title}</Title>
        {seeAllHref && (
          <Anchor component={Link} href={seeAllHref} size="sm" style={{ whiteSpace: "nowrap" }}>
            <Group gap={2} wrap="nowrap">
              {t("seeAll")}
              <IconChevronRight size={14} />
            </Group>
          </Anchor>
        )}
      </Group>
      {children}
    </section>
  );
};

export default HomeSection;
