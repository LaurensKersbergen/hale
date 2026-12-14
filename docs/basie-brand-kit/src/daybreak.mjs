// Daybreak is an illustration. Its silhouette comes directly from the i,
// but it never changes the wordmark. The paper edge and horizon share y=220.
const rays = `M106 172Q85 167 68 160C59 157 62 146 71 148L109 164Q115 170 106 172Z
  M120 130Q101 119 86 104C80 98 88 90 95 96Q113 111 127 125C131 131 126 135 120 130Z
  M161 88Q150 77 143 61C140 53 150 50 154 58L169 83C172 89 166 94 161 88Z
  M215 61L210 26C209 15 221 15 222 25L224 60C224 67 216 68 215 61Z
  M284 58C285 44 290 31 293 22C296 14 307 17 304 27Q299 44 292 61C290 67 283 65 284 58Z
  M345 87L366 58C372 51 381 57 376 64Q365 81 352 93C347 98 341 93 345 87Z
  M387 127Q402 113 420 104C429 100 435 110 426 115L392 135C385 138 381 132 387 127Z
  M399 164L438 152C448 150 451 161 441 163L402 173C394 174 392 166 399 164Z`;

const spark = 'M0 -16Q1.6 -2 12 0Q1 1 0 16Q-2 1.7 -12 0Q-1 -2 0 -16Z';
const stars = [[87,153,0.95],[121,92,0.52],[170,56,0.83],[314,37,0.62],[396,93,1.2],[427,156,0.52]];
const eye = 'M-7 0C-7 -10 -4.1 -16 .4 -16C5 -16 7.1 -9 7.1 -.5C7.1 9 4.6 16 .4 16C-4.2 16 -7 8 -7 0Z';
const closing = 'M-14 -3C-11 8 6 13 13 -4';
const hand = `M-30 0C-29 -16 -20 -26 2 -25C21 -24 30 -13 30 1
  C30 15 17 16 12 8C9 22 -10 21 -12 8C-20 19 -32 12 -30 0Z`;

function lightAndPaper(c, dark) {
  return `<defs>
  <clipPath id="above"><path d="M0 0H500V220H0Z"/></clipPath>
  <radialGradient id="sky" cx=".34" cy=".04" r=".88">
    <stop stop-color="${dark ? c.milk : c.straw}"/>
    <stop offset=".54" stop-color="${dark ? c['icon-mid'] : c.apricot}"/>
    <stop offset="1" stop-color="${dark ? c.dusk : c.rose}"/>
  </radialGradient>
  <radialGradient id="cheek">
    <stop stop-color="${dark ? c.rose : c.ember}" stop-opacity=".51"/>
    <stop offset="1" stop-color="${dark ? c.rose : c.ember}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="palm" x2=".26" y2="1">
    <stop stop-color="${dark ? c.milk : c.straw}"/>
    <stop offset=".68" stop-color="${dark ? c.dusk : c.apricot}"/>
    <stop offset="1" stop-color="${dark ? c['icon-mid'] : c.rose}"/>
  </linearGradient>
  <filter id="tooth" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".67" numOctaves="3" stitchTiles="stitch" seed="19"/>
    <feColorMatrix values="1.8 0 0 0 -.32  1.8 0 0 0 -.32  1.8 0 0 0 -.32  0 0 0 0 .12"/>
    <feComposite in2="SourceGraphic" operator="in"/>
    <feBlend in2="SourceGraphic" mode="multiply"/>
  </filter>
  </defs>`;
}

function expression(c, state) {
  const sleeping = state === 'night';
  const wink = state === 'hello';
  const left = sleeping ? closing : eye;
  const right = wink ? 'M-11 -1Q-2 -15 13 -6' : left;
  const smile = wink ? 'M-19 19C-11 41 15 43 21 16' :
    sleeping ? 'M-11 19C-4 27 6 27 12 18' : 'M-19 17C-12 36 15 35 21 12';
  return `<g transform="translate(${sleeping ? '245 159' : '234 149'}) rotate(${wink ? -9 : sleeping ? 6 : -5})">
    <g fill="url(#cheek)">
      <ellipse cx="-56" cy="19" rx="27" ry="16"/><ellipse cx="58" cy="17" rx="29" ry="17"/>
    </g>
    <g stroke="${c.ink}" stroke-width="6.5" stroke-linecap="round" fill="none">
      <path d="${left}" transform="translate(-33 0)" ${!sleeping ? `fill="${c.ink}" stroke="none"` : ''}/>
      <path d="${right}" transform="translate(34 0)" ${!sleeping && !wink ? `fill="${c.ink}" stroke="none"` : ''}/>
      <path d="${smile}"/>
    </g>
    <path d="M-64 15l-4 6m11 -6 -4 7m11 -6 -3 6M52 15l-4 6m12 -7 -4 7m11 -7 -4 6"
      stroke="${c.ink}" stroke-opacity=".58" stroke-width="2.3" stroke-linecap="round"/>
  </g>`;
}

function greet(c, dot, state) {
  const night = state === 'night';
  const fringe = night
    ? stars.map(([x,y,k]) => `<path d="${spark}" transform="translate(${x} ${y}) scale(${k})" fill="${c.straw}"/>`).join('')
    : `<path d="${rays}" fill="${c.rose}"/>`;
  return `<g clip-path="url(#above)">
    <g class="peek">
      ${fringe}
      <g filter="url(#tooth)">
        <path d="${dot}" transform="translate(125 76) scale(2.5)" fill="url(#sky)"/>
      </g>
      ${expression(c, state)}
    </g>
  </g>`;
}

function fingers(c) {
  return [[171, 1], [329, -1]].map(([x, side]) => `<g transform="translate(${x} 221) scale(${side} 1) rotate(-6)">
      <path d="${hand}" transform="translate(0 3)" fill="${c.ink}" opacity=".11"/>
      <path d="${hand}" fill="url(#palm)" stroke="${c.ink}" stroke-width="3.6" stroke-linejoin="round"/>
      <path d="M-12 8Q-13.2 4 -12.8 -3M12 8Q11 3.5 11.5 -4" stroke="${c.ink}" stroke-linecap="round" stroke-width="3.4" fill="none"/>
    </g>`).join('\n    ');
}

export function daybreak(c, dot, state) {
  const night = state === 'night';
  return `${lightAndPaper(c, night)}
    ${greet(c, dot, state)}
    <path fill="${night ? c.milk : c.ink}" d="M33 220Q99 216 243 218T465 218C477 218 478 222 464 223Q328 226 254 224T34 224C23 224 22 221 33 220Z"/>
    <path fill="${night ? c.dusk : c.rose}" d="M218 241Q254 238 287 242C294 244 289 247 279 247L217 246Q207 244 218 241ZM143 255Q177 251 218 254C230 258 213 259 209 259L145 259Q136 258 143 255ZM266 262Q303 258 338 261C346 262 349 266 335 266L270 267Q257 264 266 262ZM209 276Q237 273 258 275C266 276 261 280 254 280H208Q197 278 209 276Z"/>
    ${fingers(c)}`;
}

// An opened envelope, constructed in layers. The seal counter-rotates so
// that the regular flower retains the same upright geometry as the files.
export function letter(c, dot, state, seal) {
  const dark = state === 'night';
  const darkPaper = dark ? c['night-card'] : c.dusk;
  const lightPaper = dark ? c.dusk : c.milk;
  const flap = 'M65 216Q65 209 73 204L223 134Q248 122 273 133L428 201Q436 206 436 214V385Q436 392 428 392H73Q65 392 65 385Z';
  return `${lightAndPaper(c, dark)}
    <defs>
      <linearGradient id="stock" x2=".7" y2="1">
        <stop stop-color="${lightPaper}"/><stop offset="1" stop-color="${darkPaper}"/>
      </linearGradient>
      <linearGradient id="fold" x1=".1" y1=".12" x2=".9" y2="1">
        <stop stop-color="${dark ? c.dusk : c.milk}"/>
        <stop offset=".85" stop-color="${darkPaper}"/>
        <stop offset="1" stop-color="${dark ? c.ink : c['icon-mid']}"/>
      </linearGradient>
      <filter id="blur" x="-32%" y="-45%" width="164%" height="190%">
        <feGaussianBlur stdDeviation="11"/>
      </filter>
    </defs>
    <g transform="translate(50 8) rotate(-5 250 229)">
      <path d="M74 215H427V394H74Z" transform="translate(3 10)" fill="${c.ink}" opacity=".21" filter="url(#blur)"/>
      <path d="${flap}" fill="url(#fold)" stroke="${darkPaper}" stroke-width="1.5"/>
      <path d="${flap}" fill="${c.ink}" opacity=".16"/>
      ${greet(c, dot, state)}
      <g filter="url(#tooth)">
        <rect x="85" y="220" width="331" height="160" rx="6" fill="${c.card}"/>
        <path d="M86 221H415" stroke="${c.ink}" stroke-width="3.5" stroke-linecap="round"/>
        <path d="M113 249H383M113 266H383M113 283H383M113 300H383" stroke="${c.dusk}" opacity=".48" stroke-width="1.5"/>
        <path d="M146 223V322" stroke="${c.rose}" opacity=".55" stroke-width="1.7"/>
        <path d="M65 212L244 310L436 209V385Q436 392 428 392H73Q65 392 65 385Z" fill="url(#stock)"/>
        <path d="M66 212L244 310L435 209" fill="none" stroke="${lightPaper}" stroke-width="2"/>
        <path d="M67 385L229 284Q249 272 271 284L434 385V389H67Z" fill="${c.ink}" opacity=".17"/>
        <path d="M65 387L229 290Q250 277 271 290L436 387Q436 392 428 392H73Q65 392 65 387Z" fill="url(#fold)"/>
        <path d="M67 387L229 290Q250 277 271 290L434 387" fill="none" stroke="${lightPaper}" stroke-opacity=".9" stroke-width="1.75"/>
      </g>
      ${fingers(c)}
      <g transform="translate(250 300) rotate(5)">
        <circle cy="3" r="34" fill="${c.ink}" opacity=".16"/>
        <circle r="34" fill="${dark ? c.milk : c.straw}"/>
        <circle r="31" fill="none" stroke="${c.ink}" stroke-opacity=".42" stroke-width="1" stroke-dasharray="2.05 2.1"/>
        <g transform="translate(-23 -23) scale(.71875)">${seal}</g>
      </g>
    </g>`;
}
