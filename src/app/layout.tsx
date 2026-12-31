import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import { Shell } from "@/components/shell";
import { AppProvider } from "@/lib/app-state";
import { UNOFFICIAL_NOTICE } from "@/lib/legal";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "Term Organize", template: "%s · Term Organize" },
  description: `Search Northeastern courses, build a schedule, and check a degree plan. ${UNOFFICIAL_NOTICE}`,
  applicationName: "Term Organize",
};

export const viewport: Viewport = {
  themeColor: "#c8102e",
  width: "device-width",
  initialScale: 1,
};

const themeBoot = `try{var t=localStorage.getItem("term-organize.theme");var d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",!!d)}catch(e){}`;

// Next copies the initial URL into history.state before React effects run.
// Pass a pasted query to AppProvider once. Search republishes only catalog links.
const searchBoot = `if (location.pathname === "/search" && location.search) {
  window.__termOrganizeQuery = new URLSearchParams(location.search).get("q") ?? "";
  history.replaceState(null, "", "/search");
}`;

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce}>{searchBoot}</script>
        <script nonce={nonce}>{themeBoot}</script>
      </head>
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        <AppProvider>
          <Shell>{children}</Shell>
        </AppProvider>
      </body>
    </html>
  );
}
