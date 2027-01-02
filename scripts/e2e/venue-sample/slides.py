"""将仓内构造的空白 PPTX 换入可按页辨识的会场示意图和声画时标。"""
from functools import lru_cache
from io import BytesIO
from math import pi, sin, exp, cos
from pathlib import Path
from xml.sax.saxutils import quoteattr
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED
import array, json, os, re, subprocess, sys, wave
from PIL import Image, ImageDraw, ImageFont

font_path = os.environ['NOTO_SC']
navy, sea, sky, ink, paper, mint, soft = '#102e49', '#087a70', '#276793', '#15344f', '#f6f7f3', '#7ce2c8', '#d9eae6'
topics = [
    ('会场导览','从门厅到主会场','入口签到','领取资料','按区入座','hall'),
    ('入场动线','从入口到报告厅','先在门厅签到','沿连廊向前','在引导处入座','hall'),
    ('签到与领证','门厅服务台','确认场次','领取胸卡','核对座席','desk'),
    ('资料领取','资料服务台','会场地图','分组安排','会议手册','desk'),
    ('主会场座席','入座指引','面向舞台','按分区入座','两侧保留通道','seat'),
    ('分组研讨','圆桌交流区','查看桌签','按组就座','推选记录人','round'),
    ('交流发言','现场发言顺序','示意主持人','接过话筒','发言后交还','talk'),
    ('茶歇安排','门厅东侧休息区','从侧门离场','沿连廊前行','在休息区取水','break'),
    ('合影安排','主会场前排','依次进入前排','面向中央镜头','结束后分排返回','seat'),
    ('分会场导览','从连廊到交流区','核对场次','按桌签就座','保留中间通道','round'),
    ('问答环节','主会场交流','示意提问','简述问题','听取回应','talk'),
    ('失物招领','门厅服务台','描述物品','核对特征','登记领取','desk'),
    ('无障碍通行','门厅与会场之间','使用平层入口','沿连廊通行','需要时联系引导员','hall'),
    ('返场路线','从休息区回场','确认会场','收好随身物品','依次入座','break'),
    ('返场就座','主会场入座准备','查看座席分区','沿两侧通道前行','面向舞台就座','seat'),
    ('入场指引','门厅到主会场','声画示意','签到处','报告厅','video'),
    ('离场指引','沿两侧通道离场','带好随身物品','沿连廊返回','在门厅集合','hall'),
    ('感谢参与','会场服务提示','检查随身物品','交还借用设备','有序离场','desk'),
    ('门厅签到','入口左侧服务台'),
    ('会场入座','沿右侧通道前行'),
]

@lru_cache(None)
def font(size):
    return ImageFont.truetype(font_path, size)

def label(d,x,y,s,size,color=navy,anchor='lm',bold=0):
    d.text((x,y),s,font=font(size),fill=color,anchor=anchor,stroke_width=bold,stroke_fill=color)

def block(d,x,y,w,h,fill,text=None,color='white',size=28,r=14):
    d.rounded_rectangle((x,y,x+w,y+h),r,fill)
    if text: label(d,x+w/2,y+h/2-2,text,size,color,'mm',1)

def circle(d,x,y,r,c):
    d.ellipse((x-r,y-r,x+r,y+r),fill=c)

def diagram(d,kind,accent):
    base='#e4edeb'
    if kind in ('hall','break'):
        block(d,751,218,752,500,base,r=28)
        for i,(x,y,s) in enumerate([(781,248,'交流区'),(1095,248,'主会场'),(781,494,'门厅'),(1135,494,'休息区')]):
            active=3 if kind=='break' else 1
            block(d,x,y,[284,378,324,338][i],194,accent if i==active else ['#bdd5df','#b4d7de','#b6dbcf','#bcd2df'][i],s,'white' if i==active else navy,36)
        if kind=='break':
            d.line((1280,410,1280,500),sea,11)
            d.polygon([(1260,484),(1300,484),(1280,512)],sea)
        else:
            d.line((686,590,827,590,827,468,1280,468,1280,448),sea,10,joint='curve')
            d.polygon([(1261,452),(1299,452),(1280,432)],sea)
            label(d,698,639,'入口',26,sea)
    elif kind=='seat':
        block(d,788,222,673,82,accent,'舞  台',size=35)
        for i in range(10):
            for j in range(7):
                x=788+i*61+(92 if i>4 else 0)
                block(d,x,353+j*43,42,23,('#5b9bc7' if i<5 else '#54b9ac') if i!=1 else sea,r=5)
        label(d,1124,693,'中  央  通  道',28,ink,'mm')
    elif kind=='round':
        for i,letter in enumerate('ABCDEF'):
            x,y=875+245*(i%3),344+240*(i//3)
            for j in range(8):
                theta=j*pi/4
                circle(d,x+100*sin(theta),y+100*cos(theta),12,'#6d9baf')
            circle(d,x,y,74,accent if i%2==0 else '#287f89')
            label(d,x,y-5,letter,58,'white','mm',1)
    elif kind=='talk':
        for x,y,w,h,col,s in [(780,224,518,190,accent,'发 言'),(953,482,530,190,sea,'回 应')]:
            block(d,x,y,w,h,col,s,size=52,r=31)
            a=x+90 if y<300 else x+w-90
            d.polygon([(a-25,y+h-3),(a+27,y+h-3),(a,y+h+32)],col)
    else:
        for j,(text,c) in enumerate([('会场地图','#bbd6e5'),('会议手册','#80c8b7'),('会务服务',accent)]):
            x,y=788+j*131,204+j*61
            block(d,x,y,407,389,c,r=16)
            if j==2:
                label(d,x+48,y+99,text,50,'white','lm',1)
                for i,w in enumerate((296,237,265)): block(d,x+48,y+191+i*43,w,10,'#bfe3d8',r=5)

def still(n):
    topic=topics[n-1]
    if n>18:
        img=Image.new('RGB',(1600,900),[navy,sea][n-19]); d=ImageDraw.Draw(img)
        mark='A' if n==19 else 'B'
        circle(d,198,200,102,'#d7efe9')
        label(d,198,183,mark,109,navy,'mm',2)
        label(d,104,445,topic[0],151,'white','lm',4)
        label(d,111,690,topic[1],88,'#d6f3ec','lm',1)
        d.line((1210,214,1460,214),mint,28)
        d.line((1350,115,1460,214,1350,312),mint,28)
        return img
    title,sub,*content,kind=topic
    accent={6:'#235c92',7:'#735381',8:'#a0562a',15:'#145684',16:sea}.get(n,sea if n%2==0 else sky)
    img=Image.new('RGB',(1600,900),paper);d=ImageDraw.Draw(img)
    block(d,92,89,47,8,accent,r=3)
    label(d,157,88,'会议服务手册   /   会场试映',31,accent,'lm',1)
    label(d,1505,74,f'{n:02}',118,accent,'rm',3)
    label(d,87,261 if n!=16 else 229,title,84,navy,'lm',3)
    label(d,94,378 if n!=16 else 345,sub,40,accent,'lm',1)
    if n!=16:
        for j,c in enumerate(content):
            y=495+j*90
            circle(d,118,y,24,accent);label(d,118,y-2,str(j+1),25,'white','mm',1)
            label(d,171,y-3,c,37,ink,'lm',1)
        diagram(d,kind,accent)
    else:
        block(d,92,439,447,91,sea,'查 看 入 场 指 引',size=35)
        block(d,800,154,704,396,navy)
        for x,mark,place,tip in [(160,'A','门厅','在服务台签到'),(1008,'B','主会场','从侧通道入座')]:
            block(d,x,579,432,212,'#e1ece8',r=22)
            circle(d,x+76,685,43,accent)
            label(d,x+76,680,mark,40,'white','mm',1)
            label(d,x+148,649,place,40,navy,'lm',1)
            label(d,x+148,717,tip,32,ink)
        d.line((732,683,862,683),sea,10)
        d.line((827,652,862,683,827,714),sea,10)
    d.line((92,815,1505,815),'#b9c9c8',2)
    label(d,93,853,'会务组    ·    场地示意',25,ink)
    label(d,1504,853,'声画演示    /    轻音' if n==16 else sub,25,ink,'rm')
    return img

def png(im):
    buf=BytesIO()
    im.save(buf,format='PNG')
    return buf.getvalue()

# 同一秒拍的音符、圆点和秒数共用同一时间源。短攻击和自然衰减避免突兀啸叫。
def video(tmp):
    length,fps,rate=16,25,48000
    notes=[261.63,329.63,392.,329.63,293.66,349.23,440.,392.,329.63,392.,493.88,440.,392.,329.63,293.66,261.63]
    audio=tmp/'guide.wav'
    with wave.open(str(audio),'wb') as stream:
        stream.setparams((1,2,rate,0,'NONE',''))
        for freq in notes:
            wavelet=array.array('h')
            for i in range(rate):
                t=i/rate
                env=(1-exp(-t*42))*exp(-t*3)*min(1,(1-t)*15)
                a=2*pi*freq*t
                wavelet.append(round(1810*env*(sin(a)+0.18*sin(2*a)+0.09*sin(3*a))))
            stream.writeframes(wavelet.tobytes())
    command=['ffmpeg','-v','error','-nostdin','-f','rawvideo','-pix_fmt','rgb24','-s','704x396','-r',str(fps),'-i','-','-i',str(audio),'-c:v','libx264','-threads','2','-crf','18','-pix_fmt','yuv420p','-g',str(fps),'-c:a','aac','-b:a','96k','-movflags','+faststart',str(tmp/'guide.mp4')]
    with subprocess.Popen(command,stdin=subprocess.PIPE) as proc:
        for f in range(fps*length):
            sec=f//fps
            frame=Image.new('RGB',(704,396),navy)
            d=ImageDraw.Draw(frame)
            label(d,45,53,'入场音乐',26,mint,'lm',1)
            label(d,660,53,'声画时标',22,'#b7d6df','rm')
            label(d,41,159,f'00:{sec:02}',80,'white','lm',2)
            label(d,261,183,f'.{(f%fps)*100//fps:02}',37,mint)
            for i in range(16):
                x=381+i*18
                y=211-int((notes[i]-205)*.37)
                block(d,x,y,11,229-y,mint if i==sec else '#447790',r=5)
                if i==sec: circle(d,x+5,y-20,9,mint)
            p=round(49+606*f/(fps*length-1))
            d.line((49,289,655,289),'#42677b',6)
            d.line((49,289,p,289),mint,6)
            circle(d,p,289,11,mint)
            label(d,45,344,'起点',23,'#cbe3ec')
            label(d,659,344,'16 秒',23,'#cbe3ec','rm')
            if f==0: poster=png(frame)
            proc.stdin.write(frame.tobytes())
        proc.stdin.close()
        assert proc.wait()==0
    return poster

def generate(tmp):
    poster=video(tmp)
    with ZipFile(tmp/'seed.pptx') as seed, ZipFile(tmp/'meeting.pptx','x',compression=ZIP_DEFLATED) as out:
        for f in seed.namelist():
            if not f.startswith(('ppt/slides/','ppt/media/')): out.writestr(f,seed.read(f))
        ref=seed.read('ppt/slides/slide1.xml').decode()
        pic,clip=re.findall('<p:pic>.*?</p:pic>',ref,re.S)
        head=ref.split('<p:sp>')[0]
        tail=ref[ref.rindex('</p:spTree>'):]
        def adjust(p,x,y,w,h):
            # 1600 × 900 像素按演示稿宽高转成 EMU。
            return re.sub('<a:xfrm>.*?</a:xfrm>',f'<a:xfrm><a:off x="{x*7620}" y="{y*7620}"/><a:ext cx="{w*7620}" cy="{h*7620}"/></a:xfrm>',p,flags=re.S)
        rel=seed.read('ppt/slides/_rels/slide1.xml.rels').decode()
        image=re.search('<Relationship Id="rIdImg1".*?/>',rel).group()
        vid=re.search('<Relationship Id="rIdVid1".*?/>',rel).group()
        for n,topic in enumerate(topics,1):
            base=adjust(pic,0,0,1600,900).replace('CoverImage',topic[0])
            extra=adjust(clip,800,154,704,396).replace('rIdImg1','rIdPoster') if n==16 else ''
            slide=head.replace('<p:cSld>','<p:cSld name='+quoteattr(topic[0])+'>')+base+extra+tail
            poster_rel=image.replace('rIdImg1','rIdPoster').replace('image1.png','poster.png')
            edges=rel.replace(image,image.replace('image1.png',f'page{n}.png')).replace(vid,vid+poster_rel if extra else '')
            out.writestr(f'ppt/slides/slide{n}.xml',slide)
            out.writestr(f'ppt/slides/_rels/slide{n}.xml.rels',edges)
            out.writestr(f'ppt/media/page{n}.png',png(still(n)))
        out.writestr('ppt/media/poster.png',poster)
        out.write(tmp/'guide.mp4','ppt/media/video1.mp4',compress_type=ZIP_STORED)
    print(json.dumps([t[0] for t in topics],ensure_ascii=False))

if __name__=='__main__': generate(Path(sys.argv[1]))
