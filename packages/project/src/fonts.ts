// 仅提取随 PPTX 解析器生成的内嵌字体，不解析任意 CSS，也不请求外部地址。
export function embeddedFaces(css: string) {
  const pattern = /@font-face\{font-family:"([^"{}]+)";src:url\((data:font\/(?:ttf|otf|woff2?);base64,[A-Za-z0-9+/=]+)\);font-weight:(bold|normal);font-style:(italic|normal);\}/gi;
  return Array.from(css.matchAll(pattern), ([, family, data, weight, style]) => ({ family, data, weight, style }));
}

export function textRuns(html: string) {
  const runs = [];
  for (const [, attrs, raw] of html.matchAll(/<span\b([^>]*?font-family:[^>]+)>([\s\S]*?)<\/span>/gi)) {
    const stack = attrs.match(/font-family:([^;"]+)/i)?.[1];
    const text = raw.replace(/<[^>]+>|&#8203;|&nbsp;|[\s\u200B]/gi, '')
      .replace(/&(?:lt|gt|amp|quot|apos);/g, k => ({'&lt;':'<','&gt;':'>','&amp;':'&','&quot;':'"','&apos;':"'"})[k]!);
    if (!stack || !text) continue;
    const family = stack.split(',')[0].trim().replace(/^['"]|['"]$/g, '');
    if (!family || stack.startsWith("Carlito,'Liberation Sans','PingFang TC',") ||
        /^(?:sans-serif|serif|monospace|system-ui)$/i.test(family)) continue;
    const weight = attrs.match(/font-weight:\s*(bold|[1-9]00)/i)?.[1] ?? 'normal';
    const style = attrs.includes('font-style:italic') ? 'italic' : 'normal';
    runs.push({ family, stack, text, weight, style });
  }
  return runs;
}
