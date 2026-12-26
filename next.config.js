/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: { unoptimized: true },   // 沒有用到 next/image,把 /_next/image 這個對外的圖片代理關掉
  experimental: {
    serverComponentsExternalPackages: ['exceljs', '@anthropic-ai/sdk'],
  },
};

export default nextConfig;
