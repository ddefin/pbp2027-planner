# Découpe l'affiche en calques (fond.webp, calques.webp) pour PosterScene.ts. Chemins à adapter. pip install opencv-python-headless pillow
import cv2,numpy as np,json,os
src=cv2.imread('/mnt/user-data/uploads/1069c260-image.jpg').astype(np.float32)
H,W=src.shape[:2]
out='/home/claude/pbp2027-planner/web/src/assets/affiche'; os.makedirs(out,exist_ok=True)
bg=np.repeat(np.median(src,axis=1,keepdims=True),W,axis=1)
def box(x,y,w,h):
    m=np.zeros((H,W),bool); m[y:y+h,x:x+w]=True; return m
def poly(p):
    m=np.zeros((H,W),np.uint8); cv2.fillPoly(m,[np.array(p,np.int32)],1); return m.astype(bool)
ell=lambda n:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(n,n))
step=lambda d,a,b:np.clip((d-a)/(b-a),0,1)
dbg=np.abs(src-bg).max(2)
# --- elements du ciel : ecart au degrade
sky={'g1':(8,315,176,102),'g2':(417,183,174,110),'c1':(57,195,56,20),'c2':(451,328,56,20),'c3':(91,433,56,20),
     'sun':(91,262,52,52),'sea':(275,199,54,49),'fx':(423,396,128,140),'s1':(66,572,42,6),'s2':(57,581,40,6),'s3':(76,589,36,8)}
alpha={}
for k,b in sky.items(): alpha[k]=step(dbg,5,26)*box(*b)
fx=alpha.pop('fx')
yy,xx=np.mgrid[:H,:W].astype(np.float32)
# feux : blanc = peu sature, bleu = sature
sat=src.max(2)-src.min(2)
blue=(np.hypot(xx-505,yy-444)<np.hypot(xx-465,yy-486)+2)
fx=fx*((np.hypot(xx-505,yy-444)<62)|(np.hypot(xx-465,yy-486)<48))*(yy+0*xx<508+30*(xx<515))
alpha['fb']=fx*blue; alpha['fw']=fx*~blue
# --- cyclistes : distance au segment fond -> buisson/arbre
bush=np.array([186,130,76],np.float32)
v=bush-bg; t=np.clip(((src-bg)*v).sum(2)/np.maximum((v*v).sum(2),1),0,1)[...,None]
dr=np.linalg.norm(src-(bg+t*v),axis=2)
z1=poly([(104,600),(126,585),(126,562),(200,520),(232,524),(232,560),(246,592),(258,620),(258,668),(104,668)])
z2=poly([(270,595),(292,585),(292,558),(320,540),(368,522),(396,524),(396,560),(408,575),(408,606),(420,620),(420,668),(270,668)])
for k,z in (('r1',z1),('r2',z2)): alpha[k]=step(cv2.GaussianBlur(dr.astype(np.float32),(3,3),.45),8,33)*z
# --- fond propre
hole=np.zeros((H,W),np.uint8)
for a in alpha.values(): hole|=(a>.03).astype(np.uint8)
hole=cv2.dilate(hole,ell(5))
base=src.copy()
skyhole=np.zeros((H,W),bool)
for k in alpha:
    if k not in('r1','r2'): skyhole|=cv2.dilate((alpha[k]>.02).astype(np.uint8),ell(7)).astype(bool)
base[skyhole]=bg[skyhole]
rh=cv2.dilate(((alpha['r1']>.03)|(alpha['r2']>.03)).astype(np.uint8),ell(5))
skyr=rh.astype(bool)&(yy<628); base[skyr]=bg[skyr]; rh=(rh.astype(bool)&~skyr).astype(np.uint8)
base=cv2.inpaint(np.clip(base,0,255).astype(np.uint8),rh*255,4,cv2.INPAINT_TELEA).astype(np.float32)
cv2.imwrite('/tmp/lay/base.png',base)
# --- jambes effacees (elles seront articulees)
leg1=poly([(150,577),(166,573),(183,567),(192,575),(196,584),(197,588),(183,607),(180,626),(190,640),(190,650),(164,650),(164,628),(156,612),(166,603),(158,597)])
keep1=poly([(150,570),(162,573),(160,590),(162,597),(128,597),(128,565)])
leg2=poly([(316,567),(344,562),(349,590),(347,616),(357,638),(354,648),(322,648),(322,628),(330,612),(333,606),(327,592),(322,584)])
for k in('r1','r2'): alpha[k]=cv2.GaussianBlur(alpha[k].astype(np.float32),(3,3),.65)
alpha['r1']=alpha['r1']*~(leg1&~(keep1&(src.mean(2)>95)))*~box(146,599,21,64)
alpha['r2']=alpha['r2']*~leg2*~box(312,596,19,62)
# --- atlas
sprites={}
for k,a in alpha.items():
    a=np.where(a<.04,0,a); ys,xs=np.where(a>0); x0,y0,x1,y1=max(xs.min()-2,0),max(ys.min()-2,0),min(xs.max()+3,W),min(ys.max()+3,H)
    A=a[y0:y1,x0:x1,None]; C=src[y0:y1,x0:x1]; B=base[y0:y1,x0:x1]
    F=np.clip((C-(1-A)*B)/np.maximum(A,.15),0,255)
    sprites[k]=(x0,y0,np.dstack([F,A*255]).astype(np.uint8))
AW=360; x=y=row=0; pos={}; atlas=np.zeros((900,AW,4),np.uint8)
for k,(x0,y0,s) in sorted(sprites.items(),key=lambda i:-i[1][2].shape[0]):
    h,w=s.shape[:2]
    if x+w>AW: x=0;y+=row+2;row=0
    atlas[y:y+h,x:x+w]=s; pos[k]=[int(v) for v in (x,y,w,h,x0,y0)]; x+=w+2; row=max(row,h)
atlas=atlas[:y+row]
from PIL import Image
Image.fromarray(cv2.cvtColor(atlas,cv2.COLOR_BGRA2RGBA)).save(out+'/calques.webp',quality=92,method=6)
Image.fromarray(cv2.cvtColor(base.clip(0,255).astype(np.uint8),cv2.COLOR_BGR2RGB)).save(out+'/fond.webp',quality=92,method=6)
json.dump(pos,open('/tmp/lay/pos.json','w')); print(json.dumps(pos))
A=atlas[...,3:]/255.; prev=(atlas[...,:3]*A+np.array([60,60,60])*(1-A)).astype(np.uint8)
n=max(H,prev.shape[0]); c=np.zeros((n,W+AW,3),np.uint8); c[:H,:W]=base.clip(0,255); c[:prev.shape[0],W:]=prev; cv2.imwrite('/tmp/lay/prev.png',c)
print({f:os.path.getsize(out+'/'+f)//1024 for f in os.listdir(out)})
