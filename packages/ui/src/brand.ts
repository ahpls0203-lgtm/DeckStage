// 冰蓝银白用于系统图标和网页。深色顶栏使用黑曜石底与主按钮同色的蓝色玻璃。更新主图后运行 pnpm icons。
const svgIcon = (source: string) => 'data:image/svg+xml,' + encodeURIComponent(source);

export const deckStageIcon = svgIcon(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" fill="none">
  <defs>
    <clipPath id="base-clip">
      <path d="M 288 0 L 736 0 C 918 0 1024 106 1024 288 L 1024 736 C 1024 918 918 1024 736 1024 L 288 1024 C 106 1024 0 918 0 736 L 0 288 C 0 106 106 0 288 0 Z" />
    </clipPath>
    <clipPath id="w1-clip">
      <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" />
    </clipPath>
    <clipPath id="w2-clip">
      <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" />
    </clipPath>
    <clipPath id="w3-clip">
      <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" />
    </clipPath>

    <filter id="blur-shadow-1" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="18" />
    </filter>
    <filter id="blur-shadow-2" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="20" />
    </filter>
    <filter id="blur-shadow-3" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="22" />
    </filter>
    <filter id="blur-fresnel" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="10" />
    </filter>
    <filter id="blur-base-bevel" x="-10%" y="-10%" width="120%" height="120%">
      <feGaussianBlur stdDeviation="6" />
    </filter>

    <linearGradient id="base-fill" x1="12%" y1="6%" x2="88%" y2="94%">
      <stop offset="0%" stop-color="#D7E6F5" />
      <stop offset="52%" stop-color="#C4D9EE" />
      <stop offset="100%" stop-color="#AEC8E5" />
    </linearGradient>
    <radialGradient id="base-ambient" cx="22%" cy="16%" r="66%">
      <stop offset="0%" stop-color="#F6FAFF" stop-opacity="0.62" />
      <stop offset="56%" stop-color="#DCEBFA" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#9BBADF" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="base-bevel" x1="14%" y1="4%" x2="86%" y2="96%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92" />
      <stop offset="38%" stop-color="#DCEAF8" stop-opacity="0.28" />
      <stop offset="76%" stop-color="#99B9DD" stop-opacity="0.45" />
      <stop offset="100%" stop-color="#769CC9" stop-opacity="0.72" />
    </linearGradient>
    <linearGradient id="base-edge" x1="12%" y1="6%" x2="88%" y2="94%">
      <stop offset="0%" stop-color="#A8C4E2" stop-opacity="0.55" />
      <stop offset="100%" stop-color="#7A9FC9" stop-opacity="0.70" />
    </linearGradient>

    <linearGradient id="w1-body" x1="8%" y1="4%" x2="90%" y2="96%">
      <stop offset="0%" stop-color="#CAE2FA" stop-opacity="0.88" />
      <stop offset="48%" stop-color="#87B6E8" stop-opacity="0.76" />
      <stop offset="84%" stop-color="#74A7DF" stop-opacity="0.80" />
      <stop offset="100%" stop-color="#699ED9" stop-opacity="0.84" />
    </linearGradient>
    <radialGradient id="w1-bloom" cx="16%" cy="12%" r="64%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.52" />
      <stop offset="55%" stop-color="#C8E1FA" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#6A9FD9" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="w1-fresnel" x1="12%" y1="0%" x2="88%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.86" />
      <stop offset="46%" stop-color="#5B92CF" stop-opacity="0.24" />
      <stop offset="100%" stop-color="#E2F0FF" stop-opacity="0.64" />
    </linearGradient>
    <linearGradient id="w1-outer-edge" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#588BC4" stop-opacity="0.62" />
      <stop offset="100%" stop-color="#3E70AA" stop-opacity="0.68" />
    </linearGradient>
    <linearGradient id="w1-rim" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.94" />
      <stop offset="45%" stop-color="#A6CBF0" stop-opacity="0.44" />
      <stop offset="100%" stop-color="#EDF6FF" stop-opacity="0.78" />
    </linearGradient>

    <linearGradient id="w2-body" x1="6%" y1="4%" x2="92%" y2="96%">
      <stop offset="0%" stop-color="#F6FAFF" stop-opacity="0.90" />
      <stop offset="48%" stop-color="#C2DDF8" stop-opacity="0.78" />
      <stop offset="84%" stop-color="#B0D1F3" stop-opacity="0.82" />
      <stop offset="100%" stop-color="#A4CAF0" stop-opacity="0.86" />
    </linearGradient>
    <radialGradient id="w2-bloom" cx="18%" cy="12%" r="64%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.62" />
      <stop offset="56%" stop-color="#E6F2FE" stop-opacity="0.16" />
      <stop offset="100%" stop-color="#9BC4EC" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="w2-fresnel" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.95" />
      <stop offset="46%" stop-color="#7EAEDB" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#F2F8FF" stop-opacity="0.76" />
    </linearGradient>
    <linearGradient id="w2-outer-edge" x1="8%" y1="0%" x2="92%" y2="100%">
      <stop offset="0%" stop-color="#5C8EC6" stop-opacity="0.58" />
      <stop offset="100%" stop-color="#4072AC" stop-opacity="0.66" />
    </linearGradient>
    <linearGradient id="w2-rim" x1="8%" y1="0%" x2="92%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98" />
      <stop offset="46%" stop-color="#BFD9F4" stop-opacity="0.46" />
      <stop offset="100%" stop-color="#F7FBFF" stop-opacity="0.86" />
    </linearGradient>

    <linearGradient id="w3-body" x1="8%" y1="2%" x2="90%" y2="98%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.95" />
      <stop offset="50%" stop-color="#E3F0FD" stop-opacity="0.86" />
      <stop offset="86%" stop-color="#D3E6FA" stop-opacity="0.88" />
      <stop offset="100%" stop-color="#C8DFF7" stop-opacity="0.92" />
    </linearGradient>
    <radialGradient id="w3-bloom" cx="18%" cy="10%" r="68%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.72" />
      <stop offset="56%" stop-color="#F2F8FF" stop-opacity="0.20" />
      <stop offset="100%" stop-color="#BDD8F4" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="w3-fresnel" x1="12%" y1="0%" x2="88%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98" />
      <stop offset="48%" stop-color="#96BFE6" stop-opacity="0.20" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.84" />
    </linearGradient>
    <linearGradient id="w3-outer-edge" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#5487C0" stop-opacity="0.62" />
      <stop offset="100%" stop-color="#3B6CA6" stop-opacity="0.70" />
    </linearGradient>
    <linearGradient id="w3-rim" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="1" />
      <stop offset="46%" stop-color="#D2E5F8" stop-opacity="0.52" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.92" />
    </linearGradient>
  </defs>

  <g clip-path="url(#base-clip)">
    <path d="M 288 0 L 736 0 C 918 0 1024 106 1024 288 L 1024 736 C 1024 918 918 1024 736 1024 L 288 1024 C 106 1024 0 918 0 736 L 0 288 C 0 106 106 0 288 0 Z" fill="url(#base-fill)" />
    <rect x="0" y="0" width="1024" height="1024" fill="url(#base-ambient)" />
    <path d="M 288 4 L 736 4 C 915.5 4 1020 108.5 1020 288 L 1020 736 C 1020 915.5 915.5 1020 736 1020 L 288 1020 C 108.5 1020 4 915.5 4 736 L 4 288 C 4 108.5 108.5 4 288 4 Z" stroke="url(#base-bevel)" stroke-width="14" filter="url(#blur-base-bevel)" />
    <path d="M 288 1.5 L 736 1.5 C 917 1.5 1022.5 107 1022.5 288 L 1022.5 736 C 1022.5 917 917 1022.5 736 1022.5 L 288 1022.5 C 107 1022.5 1.5 917 1.5 736 L 1.5 288 C 1.5 107 107 1.5 288 1.5 Z" stroke="url(#base-edge)" stroke-width="3" />


    <g transform="translate(597 383)">
      <rect x="-331" y="-215" width="670" height="454" rx="78" ry="78" fill="#325F94" opacity="0.26" filter="url(#blur-shadow-1)" />
      <g clip-path="url(#w1-clip)">
        <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" fill="url(#w1-body)" />
        <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" fill="url(#w1-bloom)" />
        <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" stroke="url(#w1-fresnel)" stroke-width="22" filter="url(#blur-fresnel)" />
      </g>
      <rect x="-333.7" y="-225.7" width="667.4" height="451.4" rx="76.7" ry="76.7" stroke="url(#w1-outer-edge)" stroke-width="2.6" />
      <rect x="-331.4" y="-223.4" width="662.8" height="446.8" rx="74.4" ry="74.4" stroke="url(#w1-rim)" stroke-width="3.2" />
      <g transform="translate(-261 -163)">
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" transform="translate(0 1.6)" stroke="#FFFFFF" stroke-opacity="0.48" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" stroke="#133460" stroke-opacity="0.96" stroke-width="6.4" stroke-linecap="butt" />
      </g>
      <g transform="translate(261 -163)">
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" transform="translate(0 1.6)" stroke="#FFFFFF" stroke-opacity="0.48" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" stroke="#133460" stroke-opacity="0.96" stroke-width="6.4" stroke-linecap="butt" />
      </g>
    </g>


    <g transform="translate(324 578) rotate(-6.8)">
      <rect x="-213" y="-195" width="438" height="418" rx="74" ry="74" fill="#265288" opacity="0.28" filter="url(#blur-shadow-2)" />
      <g clip-path="url(#w2-clip)">
        <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" fill="url(#w2-body)" />
        <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" fill="url(#w2-bloom)" />
        <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" stroke="url(#w2-fresnel)" stroke-width="22" filter="url(#blur-fresnel)" />
      </g>
      <rect x="-217.7" y="-207.7" width="435.4" height="415.4" rx="72.7" ry="72.7" stroke="url(#w2-outer-edge)" stroke-width="2.6" />
      <rect x="-215.4" y="-205.4" width="430.8" height="410.8" rx="70.4" ry="70.4" stroke="url(#w2-rim)" stroke-width="3.2" />
      <g transform="translate(-149 -147)">
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" transform="translate(0 1.6)" stroke="#FFFFFF" stroke-opacity="0.52" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" stroke="#133460" stroke-opacity="0.96" stroke-width="6.4" stroke-linecap="butt" />
      </g>
      <g transform="translate(149 -147)">
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" transform="translate(0 1.6)" stroke="#FFFFFF" stroke-opacity="0.52" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" stroke="#133460" stroke-opacity="0.96" stroke-width="6.4" stroke-linecap="butt" />
      </g>
    </g>


    <g transform="translate(644 716) rotate(3.2)">
      <rect x="-222" y="-122" width="456" height="276" rx="68" ry="68" fill="#1D477B" opacity="0.30" filter="url(#blur-shadow-3)" />
      <g clip-path="url(#w3-clip)">
        <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" fill="url(#w3-body)" />
        <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" fill="url(#w3-bloom)" />
        <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" stroke="url(#w3-fresnel)" stroke-width="22" filter="url(#blur-fresnel)" />
      </g>
      <rect x="-226.7" y="-136.7" width="453.4" height="273.4" rx="66.7" ry="66.7" stroke="url(#w3-outer-edge)" stroke-width="2.6" />
      <rect x="-224.3" y="-134.3" width="448.6" height="268.6" rx="64.3" ry="64.3" stroke="url(#w3-rim)" stroke-width="3.4" />
      <g transform="translate(-162 -74)">
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" transform="translate(0 1.6)" stroke="#FFFFFF" stroke-opacity="0.56" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" stroke="#133460" stroke-opacity="0.96" stroke-width="6.4" stroke-linecap="butt" />
      </g>
      <g transform="translate(162 -74)">
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" transform="translate(0 1.6)" stroke="#FFFFFF" stroke-opacity="0.56" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" stroke="#133460" stroke-opacity="0.96" stroke-width="6.4" stroke-linecap="butt" />
      </g>
    </g>
  </g>
</svg>`);

const darkIcon = svgIcon(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" fill="none">
  <defs>
    <clipPath id="base-clip">
      <path d="M 288 0 L 736 0 C 918 0 1024 106 1024 288 L 1024 736 C 1024 918 918 1024 736 1024 L 288 1024 C 106 1024 0 918 0 736 L 0 288 C 0 106 106 0 288 0 Z" />
    </clipPath>
    <clipPath id="w1-clip">
      <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" />
    </clipPath>
    <clipPath id="w2-clip">
      <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" />
    </clipPath>
    <clipPath id="w3-clip">
      <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" />
    </clipPath>

    <filter id="blur-shadow-1" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="20" />
    </filter>
    <filter id="blur-shadow-2" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="22" />
    </filter>
    <filter id="blur-shadow-3" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="24" />
    </filter>
    <filter id="blur-fresnel" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="10" />
    </filter>
    <filter id="blur-base-bevel" x="-10%" y="-10%" width="120%" height="120%">
      <feGaussianBlur stdDeviation="6" />
    </filter>

    <linearGradient id="base-fill" x1="12%" y1="6%" x2="88%" y2="94%">
      <stop offset="0%" stop-color="#282B33" />
      <stop offset="48%" stop-color="#121418" />
      <stop offset="100%" stop-color="#101116" />
    </linearGradient>
    <radialGradient id="base-ambient" cx="24%" cy="18%" r="68%">
      <stop offset="0%" stop-color="#657087" stop-opacity="0.23" />
      <stop offset="55%" stop-color="#3B82F6" stop-opacity="0.045" />
      <stop offset="100%" stop-color="#0B0C0F" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="base-bevel" x1="14%" y1="4%" x2="86%" y2="96%">
      <stop offset="0%" stop-color="#BBC4D4" stop-opacity="0.55" />
      <stop offset="35%" stop-color="#697283" stop-opacity="0.30" />
      <stop offset="72%" stop-color="#363D4A" stop-opacity="0.46" />
      <stop offset="100%" stop-color="#434853" stop-opacity="0.45" />
    </linearGradient>

    <linearGradient id="w1-body" x1="8%" y1="4%" x2="90%" y2="96%">
      <stop offset="0%" stop-color="#629FFF" stop-opacity="0.87" />
      <stop offset="46%" stop-color="#3B82F6" stop-opacity="0.83" />
      <stop offset="82%" stop-color="#2563EB" stop-opacity="0.77" />
      <stop offset="100%" stop-color="#3B82F6" stop-opacity="0.85" />
    </linearGradient>
    <radialGradient id="w1-bloom" cx="16%" cy="12%" r="65%">
      <stop offset="0%" stop-color="#B5D8FF" stop-opacity="0.26" />
      <stop offset="55%" stop-color="#579BFF" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#2563EB" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="w1-fresnel" x1="12%" y1="0%" x2="88%" y2="100%">
      <stop offset="0%" stop-color="#D6E8FF" stop-opacity="0.84" />
      <stop offset="45%" stop-color="#5297FF" stop-opacity="0.18" />
      <stop offset="100%" stop-color="#77AFFF" stop-opacity="0.62" />
    </linearGradient>
    <linearGradient id="w1-rim" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#EDF5FF" stop-opacity="0.97" />
      <stop offset="42%" stop-color="#74ADFF" stop-opacity="0.62" />
      <stop offset="76%" stop-color="#5794FF" stop-opacity="0.56" />
      <stop offset="100%" stop-color="#C0DBFF" stop-opacity="0.85" />
    </linearGradient>

    <linearGradient id="w2-body" x1="6%" y1="4%" x2="92%" y2="96%">
      <stop offset="0%" stop-color="#97C6FF" stop-opacity="0.83" />
      <stop offset="48%" stop-color="#5DA0FF" stop-opacity="0.74" />
      <stop offset="84%" stop-color="#418AFB" stop-opacity="0.70" />
      <stop offset="100%" stop-color="#68A9FF" stop-opacity="0.81" />
    </linearGradient>
    <radialGradient id="w2-bloom" cx="18%" cy="12%" r="64%">
      <stop offset="0%" stop-color="#D2E8FF" stop-opacity="0.33" />
      <stop offset="56%" stop-color="#76B3FF" stop-opacity="0.08" />
      <stop offset="100%" stop-color="#3B82F6" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="w2-fresnel" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#EDF6FF" stop-opacity="0.89" />
      <stop offset="46%" stop-color="#75AEFF" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#A3CBFF" stop-opacity="0.75" />
    </linearGradient>
    <linearGradient id="w2-rim" x1="8%" y1="0%" x2="92%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98" />
      <stop offset="44%" stop-color="#AAD1FF" stop-opacity="0.65" />
      <stop offset="76%" stop-color="#88BAFF" stop-opacity="0.53" />
      <stop offset="100%" stop-color="#E4F1FF" stop-opacity="0.89" />
    </linearGradient>

    <linearGradient id="w3-body" x1="8%" y1="2%" x2="90%" y2="98%">
      <stop offset="0%" stop-color="#D8EBFF" stop-opacity="0.84" />
      <stop offset="48%" stop-color="#A6CCFF" stop-opacity="0.77" />
      <stop offset="84%" stop-color="#82B5FF" stop-opacity="0.74" />
      <stop offset="100%" stop-color="#BDD9FF" stop-opacity="0.85" />
    </linearGradient>
    <radialGradient id="w3-bloom" cx="18%" cy="10%" r="68%">
      <stop offset="0%" stop-color="#F1F7FF" stop-opacity="0.35" />
      <stop offset="56%" stop-color="#BEDDFF" stop-opacity="0.09" />
      <stop offset="100%" stop-color="#75AEFF" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="w3-fresnel" x1="12%" y1="0%" x2="88%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.95" />
      <stop offset="48%" stop-color="#C2DBFF" stop-opacity="0.23" />
      <stop offset="100%" stop-color="#DFEEFF" stop-opacity="0.82" />
    </linearGradient>
    <linearGradient id="w3-rim" x1="10%" y1="0%" x2="90%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="1" />
      <stop offset="44%" stop-color="#D9EBFF" stop-opacity="0.78" />
      <stop offset="76%" stop-color="#BCD9FF" stop-opacity="0.71" />
      <stop offset="100%" stop-color="#F4F9FF" stop-opacity="0.97" />
    </linearGradient>
  </defs>

  <g clip-path="url(#base-clip)">
    <path d="M 288 0 L 736 0 C 918 0 1024 106 1024 288 L 1024 736 C 1024 918 918 1024 736 1024 L 288 1024 C 106 1024 0 918 0 736 L 0 288 C 0 106 106 0 288 0 Z" fill="url(#base-fill)" />
    <rect x="0" y="0" width="1024" height="1024" fill="url(#base-ambient)" />
    <path d="M 288 4 L 736 4 C 915.5 4 1020 108.5 1020 288 L 1020 736 C 1020 915.5 915.5 1020 736 1020 L 288 1020 C 108.5 1020 4 915.5 4 736 L 4 288 C 4 108.5 108.5 4 288 4 Z" stroke="url(#base-bevel)" stroke-width="14" filter="url(#blur-base-bevel)" />


    <g transform="translate(597 383)">
      <rect x="-329" y="-211" width="670" height="454" rx="78" ry="78" fill="#050507" opacity="0.56" filter="url(#blur-shadow-1)" />
      <g clip-path="url(#w1-clip)">
        <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" fill="url(#w1-body)" />
        <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" fill="url(#w1-bloom)" />
        <rect x="-335" y="-227" width="670" height="454" rx="78" ry="78" stroke="url(#w1-fresnel)" stroke-width="24" filter="url(#blur-fresnel)" />
      </g>
      <rect x="-333.4" y="-225.4" width="666.8" height="450.8" rx="76.4" ry="76.4" stroke="url(#w1-rim)" stroke-width="3.2" />
      <g transform="translate(-261 -163)">
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" transform="translate(0 2)" stroke="#101C36" stroke-opacity="0.38" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" stroke="#F3F4F6" stroke-opacity="0.98" stroke-width="6.4" stroke-linecap="butt" />
      </g>
      <g transform="translate(261 -163)">
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" transform="translate(0 2)" stroke="#101C36" stroke-opacity="0.38" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" stroke="#F3F4F6" stroke-opacity="0.98" stroke-width="6.4" stroke-linecap="butt" />
      </g>
    </g>


    <g transform="translate(324 578) rotate(-6.8)">
      <rect x="-211" y="-191" width="438" height="418" rx="74" ry="74" fill="#050507" opacity="0.60" filter="url(#blur-shadow-2)" />
      <g clip-path="url(#w2-clip)">
        <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" fill="url(#w2-body)" />
        <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" fill="url(#w2-bloom)" />
        <rect x="-219" y="-209" width="438" height="418" rx="74" ry="74" stroke="url(#w2-fresnel)" stroke-width="24" filter="url(#blur-fresnel)" />
      </g>
      <rect x="-217.4" y="-207.4" width="434.8" height="414.8" rx="72.4" ry="72.4" stroke="url(#w2-rim)" stroke-width="3.2" />
      <g transform="translate(-149 -147)">
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" transform="translate(0 2)" stroke="#101C36" stroke-opacity="0.38" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" stroke="#F3F4F6" stroke-opacity="0.98" stroke-width="6.4" stroke-linecap="butt" />
      </g>
      <g transform="translate(149 -147)">
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" transform="translate(0 2)" stroke="#101C36" stroke-opacity="0.38" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" stroke="#F3F4F6" stroke-opacity="0.98" stroke-width="6.4" stroke-linecap="butt" />
      </g>
    </g>


    <g transform="translate(644 716) rotate(3.2)">
      <rect x="-220" y="-118" width="456" height="276" rx="68" ry="68" fill="#050507" opacity="0.64" filter="url(#blur-shadow-3)" />
      <g clip-path="url(#w3-clip)">
        <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" fill="url(#w3-body)" />
        <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" fill="url(#w3-bloom)" />
        <rect x="-228" y="-138" width="456" height="276" rx="68" ry="68" stroke="url(#w3-fresnel)" stroke-width="24" filter="url(#blur-fresnel)" />
      </g>
      <rect x="-226.3" y="-136.3" width="452.6" height="272.6" rx="66.3" ry="66.3" stroke="url(#w3-rim)" stroke-width="3.4" />
      <g transform="translate(-162 -74)">
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" transform="translate(0 2)" stroke="#101C36" stroke-opacity="0.38" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -4.8 -17.5 L -9.5 -17.5 A 8 8 0 0 0 -17.5 -9.5 L -17.5 9.5 A 8 8 0 0 0 -9.5 17.5 L -4.8 17.5 M 4.8 -17.5 L 9.5 -17.5 A 8 8 0 0 1 17.5 -9.5 L 17.5 9.5 A 8 8 0 0 1 9.5 17.5 L 4.8 17.5" stroke="#F3F4F6" stroke-opacity="0.98" stroke-width="6.4" stroke-linecap="butt" />
      </g>
      <g transform="translate(162 -74)">
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" transform="translate(0 2)" stroke="#101C36" stroke-opacity="0.38" stroke-width="6.4" stroke-linecap="butt" />
        <path d="M -17.58 -4.71 A 18.2 18.2 0 0 1 17.58 -4.71 M 17.58 4.71 A 18.2 18.2 0 0 1 -17.58 4.71" stroke="#F3F4F6" stroke-opacity="0.98" stroke-width="6.4" stroke-linecap="butt" />
      </g>
    </g>
  </g>
</svg>`);

export function deckStageIconForTheme(theme: 'light' | 'dark'): string {
  return theme === 'dark' ? darkIcon : deckStageIcon;
}
