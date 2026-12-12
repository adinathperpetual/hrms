import { useBrand, splitName } from './Brand.jsx';

/** Default mark (a tick) in a rounded square, used until a company uploads its own logo. */
export function DefaultMark({ size = 36, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" className={className} aria-hidden="true">
      <rect width="512" height="512" rx="116" fill="#15233F" />
      <path d="M150 268 L226 344 L366 184" fill="none" stroke="#FFFFFF" strokeWidth="48" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The company logo: the one HR uploaded in Settings → Branding, or the default mark. */
export function LogoMark({ size = 36, className = '' }) {
  const { logo } = useBrand();
  if (logo) return <img src={logo} width={size} height={size} alt="" className={`object-contain rounded-[22%] bg-white ${className}`} style={{ width: size, height: size }} />;
  return <DefaultMark size={size} className={className} />;
}

export default function Logo({ size = 36, light = false, className = '' }) {
  const { name } = useBrand();
  const [main, last] = splitName(name);
  return (
    <span className={`inline-flex items-center gap-2.5 min-w-0 ${className}`} aria-label={name}>
      <LogoMark size={size} className={`shrink-0 ${light ? 'ring-1 ring-white/15 rounded-[10px]' : ''}`} />
      <span className={`font-display text-[17px] leading-tight tracking-tight truncate ${light ? 'text-white' : 'text-ink'}`}>
        <span className="font-extrabold">{main}</span>{last && ' '}
        {last && <span className={`font-semibold ${light ? 'text-cobalt-300' : 'text-muted'}`}>{last}</span>}
      </span>
    </span>
  );
}

/** A name and logo as they will look on the dark menu, for previews before saving. */
export function PreviewLogo({ name, logo }) {
  const [main, last] = splitName(name);
  return (
    <span className="inline-flex items-center gap-2.5 min-w-0">
      {logo ? <img src={logo} alt="" className="w-9 h-9 rounded-[22%] bg-white object-contain" /> : <DefaultMark size={36} />}
      <span className="font-display text-[17px] text-white truncate"><b className="font-extrabold">{main}</b>{last && <> <span className="font-semibold text-cobalt-300">{last}</span></>}</span>
    </span>
  );
}
