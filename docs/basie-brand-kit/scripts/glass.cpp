// Optical study of the continuous line. Optional artwork source; see render-glass.py.
// The curve passes over and under itself. Trace light through the resulting glass,
// including its internal reflections, rather than painting a gradient on a flat logo.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <thread>
#include <vector>

using namespace std;
constexpr double pi = 3.141592653589793;
struct V {
    double x, y, z;
    V operator+(V a) const { return {x+a.x, y+a.y, z+a.z}; }
    V operator-(V a) const { return {x-a.x, y-a.y, z-a.z}; }
    V operator*(V a) const { return {x*a.x, y*a.y, z*a.z}; }
    V operator*(double a) const { return {x*a, y*a, z*a}; }
    V inv() const { return {1/x, 1/y, 1/z}; }
    V expv() const { return {exp(x), exp(y), exp(z)}; }
};
const V one = {1,1,1};
double dot(V a,V b) { return a.x*b.x+a.y*b.y+a.z*b.z; }
V cross(V a,V b) { return {a.y*b.z-a.z*b.y, a.z*b.x-a.x*b.z, a.x*b.y-a.y*b.x}; }
V unit(V a) { return a*(1/sqrt(dot(a,a))); }
V mix(V a,V b,double t) { return a+(b-a)*t; }
double sat(double u) { return clamp(u,0.,1.); }
double ease(double u) { u=sat(u); return u*u*(3-2*u); }
V rgb(const char *hex) {
    int n = int(strtol(hex,nullptr,16));
    return V{double(n>>16),double((n>>8)&255),double(n&255)}*(1./255);
}

// A signed viewing angle, not an animation time. Zero is the poster.
double a, turn, sway;
V dye[4];
V centre(double t) {
    double k=1/(1+a);
    double x=(cos(t+pi/4)+a*cos(pi/4-3*t))*k;
    double y=(sin(t+pi/4)+a*sin(pi/4-3*t))*k;
    double z=-.27*sin(4*t)+.095*sin(8*t);
    double u=x*cos(turn)-z*sin(turn), w=x*sin(turn)+z*cos(turn);
    return {u, y*cos(sway)+w*sin(sway), w*cos(sway)-y*sin(sway)};
}
V absorption(double t) {
    double s=t*2/pi;
    int i=int(s)%4;
    V col=mix(dye[i],dye[(i+1)%4],ease(s-int(s)));
    double h=max({col.x,col.y,col.z});
    return (col-one*(h+.03))*7.3;
}

// A regular parameter grid allows a small bounding hierarchy with no mesh file.
constexpr int U=384, W=64;
struct Vertex { V p, n, dye; };
Vertex tube[U+1][W+1];
struct Box { V lo,hi; int left=0,right=0,u=0,w=0; };
vector<Box> boxes;
int subdivide(int i,int j,int nu,int nw) {
    Box b{{10,10,10},{-10,-10,-10}};
    for (int u=i;u<=i+nu;++u) for(int w=j;w<=j+nw;++w) {
        V p=tube[u][w].p;
        b.lo={min(b.lo.x,p.x),min(b.lo.y,p.y),min(b.lo.z,p.z)};
        b.hi={max(b.hi.x,p.x),max(b.hi.y,p.y),max(b.hi.z,p.z)};
    }
    if (nu==3&&nw==2) { b.u=i;b.w=j; }
    else if (nu>3&&(nw==2||nu>=nw/2)) {
        b.left=subdivide(i,j,nu/2,nw); b.right=subdivide(i+nu/2,j,nu/2,nw);
    } else {
        b.left=subdivide(i,j,nu,nw/2); b.right=subdivide(i,j+nw/2,nu,nw/2);
    }
    boxes.push_back(b);
    return int(boxes.size()-1);
}
void sculpt() {
    for(int i=0;i<=U;++i) {
        double t=i*2*pi/U;
        V tangent=unit(centre(t+.0001)-centre(t-.0001));
        V u=unit(cross({sin(-turn),sin(sway)*cos(turn),cos(sway)*cos(turn)},tangent));
        V v=cross(tangent,u);
        for(int j=0;j<=W;++j) {
            double p=j*2*pi/W;
            double r=(.118+.03*cos(4*t)+.009*sin(8*t))*(1+.034*sin(3*p+4*t)+.008*cos(6*p+4*t));
            tube[i][j]={centre(t)+(u*cos(p)+v*(1.12*sin(p)))*r,{},absorption(t)};
        }
    }
    for(int i=0;i<=U;++i) for(int j=0;j<=W;++j) {
        V du=tube[(i+1)%U][j].p-tube[(i+U-1)%U][j].p;
        V dw=tube[i][(j+1)%W].p-tube[i][(j+W-1)%W].p;
        tube[i][j].n=unit(cross(dw,du));
    }
    subdivide(0,0,U,W);
}
struct Ray { V p,d,inv; };
struct Hit { double t=20; V n{},dye{}; };
void triangle(Ray ray,Hit& h,const Vertex& v,const Vertex& b,const Vertex& c) {
    V e=b.p-v.p, f=c.p-v.p, r=cross(ray.d,f), s=ray.p-v.p;
    double det=dot(e,r);
    if(abs(det)<1e-12)return;
    double x=dot(s,r)/det;
    if (x<0||x>1)return;
    V q=cross(s,e);
    double y=dot(ray.d,q)/det;
    if(y<0||x+y>1)return;
    double t=dot(f,q)/det;
    if(t<.00003||t>=h.t)return;
    h.t=t;
    h.n=v.n*(1-x-y)+b.n*x+c.n*y;
    h.dye=v.dye*(1-x-y)+b.dye*x+c.dye*y;
}
void intersect(int index,const Ray& ray,Hit& h) {
    const auto& b=boxes[index];
    V l=(b.lo-ray.p)*ray.inv,r=(b.hi-ray.p)*ray.inv;
    double start=max(max(min(l.x,r.x),min(l.y,r.y)),max(0.,min(l.z,r.z)));
    double end=min(min(max(l.x,r.x),max(l.y,r.y)),min(h.t,max(l.z,r.z)));
    if(end<start)return;
    if(b.right) { intersect(b.left,ray,h);intersect(b.right,ray,h);return; }
    for(int i=b.u;i<b.u+3;++i) for(int j=b.w;j<b.w+2;++j) {
        triangle(ray,h,tube[i][j],tube[i+1][j],tube[i][j+1]);
        triangle(ray,h,tube[i+1][j+1],tube[i+1][j],tube[i][j+1]);
    }
}

// A paper sweep, dark flags, two long softboxes and a narrow strip light.
double band(double t,double width,double fall) { return ease((width+fall-abs(t))/fall); }
V studio(V d,V p,bool reflection) {
    double x=d.x+.11*p.x,y=d.y+.12*p.y,z=d.z;
    double diag=y-.27*x+.06*p.x;
    if(!reflection) {
        double sky=.97-.24*y-.16*x+.075*p.z;
        sky-=.41*band(diag-.54,.018,.25);
        sky-=.34*band(x+.12*y+.72,.016,.15);
        sky+=.47*band(y-.25*x-.245,.009,.17);
        sky+=.43*band(x-.44*y-.45,.012,.17);
        sky+=.32*band(x-.43*y-.58,.004,.012);
        return V{1,.986,.994}*sky;
    }
    double k=.31-.23*y+2.6*band(z+.80,.024,.05);
    k+=4.9*band(diag+.67,.035,.07)*band(x+.21,.46,.1);
    k+=2.5*band(diag+.5,.013,.027)*band(x+.21,.45,.16);
    k+=4.1*band(x-.15*y+.73,.034,.045)*band(y-.045,.4,.18);
    k+=2*band(x-.15*y+.615,.009,.023)*band(y+.025,.26,.16);
    k+=4*band(x+.32*y-.85,.021,.035)*band(y,.24,.18);
    k+=1.7*band(y+.3*x-.69,.012,.035);
    k+=1.3*band(x+.27*y+.3,.018,.24)*band(y+.32,.15,.27);
    k+=1.35*band(z+.35,.015,.025);
    return {k,k,k*1.03};
}
V trace(double x,double y,bool& covered) {
    V p={x,y,3}, d={.000001,.000001,-1}, energy=one,result={};
    for(int bounce=0;bounce<12;++bounce) {
        Hit h;
        intersect(int(boxes.size()-1),{p,d,d.inv()},h);
        if(h.t>=20) return bounce? result+energy*studio(d,p,false) : V{};
        covered=true;
        p=p+d*h.t;
        V n=unit(h.n);
        bool inside=dot(n,d)>0;
        if(inside) {
            n=n*(-1);
            energy=energy*(h.dye*min(.64,h.t)).expv();
        }
        double cosA=sat(-dot(n,d));
        V r=d+n*(2*cosA);
        double eta=inside?1.47:1/1.47;
        double q=1-eta*eta*(1-cosA*cosA);
        if(q<0) { d=r;continue; }
        double f=.036+.964*pow(1-(inside?sqrt(q):cosA),5.);
        if(!inside) {
            V reflected=studio(r,p,true);
            double height=.5+.5*dot(n,{-.45,-.72,.53});
            result=result+energy*reflected*(f+.068);
            energy=energy*((1-f)*(.82+.22*height+.19*p.z));
        } else energy=energy*(1-.4*f);
        d=d*eta+n*(eta*cosA-sqrt(q));
    }
    return result+energy*.35;
}

// The output is straight RGBA on stdout. Coverage is independent of the
// background, so a single print master can be placed on light and dark paper.
int main(int argc,char** argv) {
    if(argc!=9)return 1;
    int size=atoi(argv[1]),samples=atoi(argv[2]);
    a=atof(argv[3]);
    const double angle=atof(argv[4]);
    // Equally spaced views let a drag move immediately and reverse along
    // exactly the same path. A slight pitch reveals the weave near the sides.
    turn=.025-1.05*angle;
    sway=.015+.09*angle-.23*angle*angle;
    for(int i=0;i<4;++i)dye[i]=rgb(argv[5+i]);
    sculpt();
    vector<unsigned char> image(size*size*4);
    atomic<int> row{0};
    auto render=[&](){
        for(int j;(j=row++)<size;) for(int i=0;i<size;++i) {
            V total={};
            int hits=0;
            for(int l=0;l<samples;++l) for(int k=0;k<samples;++k) {
                bool on=false;
                V c=trace(((i+(k+.5)/samples)/size-.5)*2.36,
                          ((j+(l+.5)/samples)/size-.5)*2.36,on);
                total=total+V{sat(c.x),sat(c.y),sat(c.z)};
                hits+=on;
            }
            if(!hits)continue;
            int at=(j*size+i)*4;
            image[at]=round(255*total.x/hits);
            image[at+1]=round(255*total.y/hits);
            image[at+2]=round(255*total.z/hits);
            image[at+3]=round(255.*hits/(samples*samples));
        }
    };
    vector<thread> jobs;
    for(int k=0;k<5;++k)jobs.emplace_back(render);
    render();
    for(auto& job:jobs)job.join();
    return fwrite(image.data(),1,image.size(),stdout)!=image.size();
}
