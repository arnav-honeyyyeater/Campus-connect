import type { Metadata, Viewport } from "next";
import "@/styles/globals.css";

export const metadata: Metadata = {
  title: { default: "Moku — Study in sync", template: "%s · Moku" },
  description: "Start a focus block, see who else is studying, and share your progress together.",
};

export const viewport: Viewport = {
  themeColor: "#f7f5ed",
  colorScheme: "light",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="antialiased min-h-screen">{children}</body>
    </html>
  );
}
