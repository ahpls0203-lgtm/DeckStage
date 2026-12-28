"""按原网格逐像素读取两张无损 PNG，记录差异边界和峰值。"""
import json
import sys
from PIL import Image, ImageChops, ImageStat

a, b = [Image.open(f).convert('RGBA') for f in sys.argv[1:3]]
assert a.size == b.size
channels = ImageChops.difference(a, b).split()
peak = channels[0]
for c in channels[1:]:
    peak = ImageChops.lighter(peak, c)
pixels = a.width * a.height

# 与主回归相同的 8×8 RGB 窗口，方差按总体计算，透明度另由峰值限制。
def similarity():
    if not peak.getbbox():
        return 1
    c1, c2 = (255*.01)**2, (255*.03)**2
    total = 0
    for y in range(0, a.height, 8):
        for x in range(0, a.width, 8):
            box = x, y, min(x+8, a.width), min(y+8, a.height)
            count = (box[2]-x)*(box[3]-y)
            if not peak.crop(box).getbbox():
                total += 3*count
                continue
            p, q = a.crop(box), b.crop(box)
            s, t = ImageStat.Stat(p), ImageStat.Stat(q)
            squares = ImageStat.Stat(ImageChops.difference(p, q)).sum2
            for i in range(3):
                u, v = s.mean[i], t.mean[i]
                var = s.var[i]+t.var[i]
                twice_cov = var - squares[i]/count + (u-v)**2
                total += count*(2*u*v+c1)*(twice_cov+c2)/((u*u+v*v+c1)*(var+c2))
    return total/(3*pixels)

print(json.dumps(dict(size=a.size, pixels=pixels, different=pixels-peak.histogram()[0],
                      peak=peak.getextrema()[1], bounds=peak.getbbox(), ssim=similarity())))
