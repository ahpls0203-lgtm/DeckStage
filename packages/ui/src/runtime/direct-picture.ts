import type { SlideTimingData } from './slide-animation-session.js';

// 填充颜色动画要继续操作原 path，本页存在这种行为时不替换图形。
function animatesFill(timing?: SlideTimingData): boolean {
  const steps = [...(timing?.main ?? []), ...(timing?.triggers ?? []).flatMap(t => t.steps)];
  return steps.some(step => step.behaviours.some(b => b.attrs?.some(a => a.toLowerCase() === 'fillcolor')));
}

/**
 * pptx2html 的矩形图片只需一次取样。把已解析的 SVG image 放回原绘制位置，
 * 避免先光栅化为 pattern 再采样。只改显示树，新旧存稿共用，源 HTML、指纹均不变。
 */
export function drawDirectPictures(slide: HTMLElement, timing?: SlideTimingData): void {
  if (animatesFill(timing)) return;
  for (const svg of slide.querySelectorAll<SVGSVGElement>('.pp-pic > svg.pp-geom')) {
    // 只识别渲染器生成的单图伸展填充。平铺、复合几何、滤镜和反射走原路径。
    const pattern = svg.querySelector<SVGPatternElement>('defs > pattern');
    // RenderContext.uid('b') 使用 36 进制序号。后续图元的编号也可以含小写字母。
    if (!pattern || !/^pp-b[0-9a-z]+$/.test(pattern.id) || pattern.childElementCount !== 1 ||
        pattern.getAttribute('patternUnits') !== 'userSpaceOnUse' ||
        pattern.getAttribute('x') !== '0' || pattern.getAttribute('y') !== '0' ||
        pattern.attributes.length !== 6 || svg.querySelector('filter, mask, use')) continue;

    const image = pattern.firstElementChild;
    if (!(image instanceof SVGImageElement) || image.hasAttribute('transform') ||
        image.hasAttribute('clip-path') || image.getAttribute('preserveAspectRatio') !== 'none') continue;
    const w = pattern.getAttribute('width');
    const h = pattern.getAttribute('height');
    if (!(Number(w) > 0 && Number(h) > 0) || svg.getAttribute('viewBox') !== '0 0 ' + w + ' ' + h) continue;
    const paths = svg.querySelectorAll('path[fill="url(#' + pattern.id + ')"]');
    const path = paths[0];
    if (paths.length !== 1 || path.attributes.length !== 3 || path.getAttribute('stroke') !== 'none' ||
        path.getAttribute('d') !== 'M0 0L' + w + ' 0L' + w + ' ' + h + 'L0 ' + h + 'Z') continue;

    // 裁剪稿沿用 blipImageMarkup 已计算的偏移和比例，并以原填充路径为边界。
    const crop = image.getAttribute('x') !== '0' || image.getAttribute('y') !== '0' ||
      image.getAttribute('width') !== w || image.getAttribute('height') !== h;
    path.replaceWith(image);
    if (crop) {
      const clip = document.createElementNS('http://www.w3.org/2000/svg', 'clipPath');
      clip.id = pattern.id;
      path.removeAttribute('fill');
      clip.append(path);
      pattern.replaceWith(clip);
      image.setAttribute('clip-path', 'url(#' + clip.id + ')');
    } else {
      pattern.remove();
    }
  }
}
