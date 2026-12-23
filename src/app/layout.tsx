import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { AppDialogProvider } from "@/components/AppDialog";
import { AppShell } from "@/components/layout/AppShell";
import { UserProvider } from "@/lib/UserContext";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "FS & EVS Operations Dashboard",
  description: "Food Service & Environmental Services staffing, attendance, and scheduling dashboard",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex h-full min-h-full overflow-hidden bg-page-plane">
        <UserProvider>
          <AppDialogProvider>
            <AppShell>{children}</AppShell>
          </AppDialogProvider>
        </UserProvider>
      </body>
    </html>
  );
}
