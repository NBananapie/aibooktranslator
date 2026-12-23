import type { NextConfig } from "next";

const isStaticExport = process.env.NEXT_STATIC_EXPORT === "1";
const backendOrigin = process.env.BACKEND_ORIGIN || "http://127.0.0.1:8000";

const nextConfig: NextConfig = isStaticExport
  ? {
      output: "export",
      trailingSlash: true,
      images: { unoptimized: true },
    }
  : {
      trailingSlash: true,
      async rewrites() {
        return [
          {
            source: "/api/:path*",
            destination: `${backendOrigin}/api/:path*`,
          },
        ];
      },
    };

export default nextConfig;
