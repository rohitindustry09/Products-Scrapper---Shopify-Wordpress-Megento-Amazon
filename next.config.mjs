/** @type {import('next').NextConfig} */
const nextConfig = {
  // Native / Node-only packages used by the scraper engine stay out of the bundle.
  serverExternalPackages: ['sharp', 'archiver', 'cheerio', 'tesseract.js'],
  poweredByHeader: false,
  reactStrictMode: true,
  devIndicators: false,
  agentRules: false,
};

export default nextConfig;
