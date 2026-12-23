import type { Metadata } from "next";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppProvider } from "../context/AppContext";
import { ToastProvider } from "../components/Toast";

export const metadata: Metadata = {
  title: "阅译 · 私有学术文献研读工作台",
  description: "基于 Google ADK 与 Gemini Live 1 的双栏学术文献精读、公式 OCR 与多端同步工作台",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" data-theme="light" suppressHydrationWarning>
      <body>
        <AppProvider>
          <ToastProvider>{children}</ToastProvider>
        </AppProvider>
      </body>
    </html>
  );
}
