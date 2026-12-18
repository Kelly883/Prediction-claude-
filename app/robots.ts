import { MetadataRoute } from 'next';
import { getBaseUrl } from '@/lib/seo/metadata';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getBaseUrl();

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/admin/', '/api/', '/dashboard/', '/payments/', '/superadmin/', '/login', '/register', '/forgot-password', '/reset-password', '/verify-email'],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}