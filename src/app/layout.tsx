import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Twiggy Genie — order food through any AI assistant",
  description:
    "Commerce backend + remote MCP server + Genie web agent. Guardrails in code: allergen/diet blocks, sanitised restaurant data, confirmation-id ordering.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
