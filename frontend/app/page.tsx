"use client"
import { Box, Container } from "@mantine/core";
import useAuthStore from "./store/useAuthStore";
import { LandingHero } from "./components/landing/Hero";
import ContinueWatching from "./components/landing/ContinueWatching";
import RecentlyArchived from "./components/landing/RecentlyArchived";
import RecordingNow from "./components/landing/RecordingNow";
import ResumeHero from "./components/landing/ResumeHero";
import ThisWeek from "./components/landing/ThisWeek";
import { useEffect } from "react";

export default function Home() {
  const { isLoggedIn, hasHydrated } = useAuthStore();

  useEffect(() => {
    document.title = "Ganymede";
  }, []);

  return (
    <div>
      {/* Render neither variant until the auth state is known, otherwise the hero flashes for logged-in users */}
      {hasHydrated && !isLoggedIn && (
        <Box mb={5}>
          <LandingHero />
        </Box>
      )}

      <Container size="7xl" mt="md">
        <RecordingNow />

        {hasHydrated && isLoggedIn && (
          <>
            <ResumeHero />
            <ContinueWatching />
          </>
        )}

        <ThisWeek />
        <RecentlyArchived count={12} />
      </Container>
    </div>
  );
}
