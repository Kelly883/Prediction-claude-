'use client';

const SOCIAL_LINKS = [
  { href: process.env.NEXT_PUBLIC_SOCIAL_X_URL, label: 'Follow us on X' },
  { href: process.env.NEXT_PUBLIC_SOCIAL_FACEBOOK_URL, label: 'Follow us on Facebook' },
  { href: process.env.NEXT_PUBLIC_SOCIAL_INSTAGRAM_URL, label: 'Follow us on Instagram' },
  { href: process.env.NEXT_PUBLIC_SOCIAL_YOUTUBE_URL, label: 'Follow us on YouTube' },
].filter((l): l is { href: string; label: string } => Boolean(l.href));

import Link from 'next/link';
import Logo from '@/components/Logo';

export default function Footer() {
  return (
    <footer className="footer">
      <div className="container footer__grid">
        <div className="footer__brand">
          <Link href="/" className="footer__logo" aria-label="PredictPro home" style={{ textDecoration: 'none', display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
            <Logo size="lg" showTagline />
          </Link>
          <p className="footer__description">
            Football predictions backed by research, data and analysis - not luck.
          </p>
          {SOCIAL_LINKS.length > 0 && (
            <nav className="footer__social" aria-label="Social media links">
              {SOCIAL_LINKS.map((l) => (
                <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" className="footer__social-link" aria-label={l.label}>
                  {l.label.replace('Follow us on ', '')}
                </a>
              ))}
            </nav>
          )}
        </div>

        <nav className="footer__nav-section" aria-labelledby="footer-platform">
          <h4 id="footer-platform" className="footer__heading">Platform</h4>
          <ul className="footer__link-list">
            <li><Link href="/football-predictions" className="footer__link">Football Predictions</Link></li>
            <li><Link href="/predictions/today" className="footer__link">Predictions Today</Link></li>
            <li><Link href="/predictions/tomorrow" className="footer__link">Predictions Tomorrow</Link></li>
            <li><Link href="/leagues/premier-league" className="footer__link">Premier League Predictions</Link></li>
            <li><Link href="/leagues/champions-league" className="footer__link">Champions League Predictions</Link></li>
            <li><Link href="/archive" className="footer__link">Results Archive</Link></li>
            <li><Link href="/pricing" className="footer__link">Pricing</Link></li>
            <li><Link href="/how-it-works" className="footer__link">How It Works</Link></li>
            <li><Link href="/faq" className="footer__link">FAQ</Link></li>
          </ul>
        </nav>

        <nav className="footer__nav-section" aria-labelledby="footer-company">
          <h4 id="footer-company" className="footer__heading">Company</h4>
          <ul className="footer__link-list">
            <li><Link href="/terms" className="footer__link">Terms of Service</Link></li>
            <li><Link href="/privacy" className="footer__link">Privacy Policy</Link></li>
            <li><Link href="/refund-policy" className="footer__link">Refund Policy</Link></li>
            <li><Link href="/guides" className="footer__link">Betting Guides</Link></li>
          </ul>
        </nav>
      </div>

      <div className="footer__bottom">
        <p className="footer__disclaimer">
          18+ only. Predictions are provided for informational purposes only and we do not guarantee winnings. Please gamble responsibly, never bet more than you can afford to lose, and only if you are of legal gambling age in your country.
        </p>
        <div className="footer__copyright-row">
          <span className="footer__copyright">&copy; 2026 PredictPro. All rights reserved.</span>
        </div>
      </div>
    </footer>
  );
}