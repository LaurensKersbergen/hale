// Off-line optical artwork for Basie. All distances are in lens radii.
// Render only the changing housing, its light and a static fine thread.
// render-throughline.py lays the same vector trace over every frame.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <thread>
#include <vector>

namespace {
using namespace std;

inline float sat(float a) { return clamp(a, 0.f, 1.f); }
inline float sq(float a) { return a * a; }
inline float length(float x, float y) { return sqrtf(x*x + y*y); }
inline float ramp(float a, float b, float x) {
    float t = sat((x-a)/(b-a));
    return t*t*(3-2*t);
}
inline float fall(float d, float width) {
    float q = sq(d / width);
    return q < 10 ? expf(-q) : 0;
}
struct RGB {
    float r, g, b;
    RGB operator+(RGB a) const { return {r+a.r, g+a.g, b+a.b}; }
    RGB operator-(RGB a) const { return {r-a.r, g-a.g, b-a.b}; }
    RGB operator*(float a) const { return {r*a, g*a, b*a}; }
};
template<class T> T mix(T a, T b, float k) { return a + (b-a)*k; }
constexpr RGB white{1,1,1};
struct Paint {
    RGB ink, milk, straw, dusk, apricot, sun, coral, orchid, night, plum;
};
struct Frame {
    float phase, watch, phone, app, opacity, fold, zoom, unit, centre, night, cutout;
    float lobe, notch;
};

// Signed distance to a rounded rectangle and to the four tangent lobes.
float box(float x, float y, float w, float h, float radius) {
    x = abs(x)-w+radius;
    y = abs(y)-h+radius;
    return length(max(x, 0.f), max(y, 0.f)) + min(0.f, max(x,y)) - radius;
}
struct Housing {
    float w, h, radius, petals, lobe, notch, tangent;
    explicit Housing(const Frame& f) {
        const float device = f.watch + f.phone + f.app;
        const float phone = f.phone / max(device, .00001f);
        const float app = f.app / max(device, .00001f);
        w = (.776f + phone*.009f + app*1.08f) * (1-.2f*f.fold);
        h = mix(.847f + phone*.65f + app*.286f, .031f, f.fold);
        radius = min(.965f*h, .418f - phone*.135f - app*.234f + f.fold*.12f);
        petals = 1-device;
        lobe = f.lobe;
        notch = f.notch;
        tangent = lobe + sqrtf(sq(1-lobe+notch)-sq(lobe));
    }
    float distance(float u, float v) const {
        if (petals <= 0) return box(u,v,w,h,radius);
        float x = max(abs(u),abs(v)), y = min(abs(u),abs(v));
        float flower = lobe*(x-tangent)+(tangent-lobe)*y > 0
            ? length(x-lobe,y-lobe) - (1-lobe) : notch - length(x-tangent,y);
        if (petals >= 1) return flower;
        return mix(box(u,v,w,h,radius), flower, petals);
    }
    float depth(float x, float y, float z) const {
        if (z < .025f || petals >= 1) return z;
        float soft = radius + .58f*min(z,.54f)*ramp(.025f,.21f,z);
        return z + (box(x,y,w,h,radius)-box(x,y,w,h,soft))*(1-petals);
    }
};

// Spatial, never temporal, grain. Dither only at quantisation.
float noise(int x, int y, uint32_t p) {
    p += uint32_t(x)*0x62e2ac63u + uint32_t(y)*0x815a8b37u;
    p ^= p>>16; p *= 0x7feb352du; p ^= p>>15; p *= 0x846ca68bu; p ^= p>>16;
    return (p&0xffff)*(1.f/65536.f)-.5f;
}

struct Scene {
    const Frame& f;
    const Paint& p;
    Housing shape;
    float s, c, aa;
    Scene(const Frame& frame, const Paint& paint): f(frame), p(paint), shape(f) {
        s = sinf(f.phase * 6.283185307f);
        c = cosf(f.phase * 6.283185307f);
        aa = 1/(f.unit*f.zoom);
    }
    float cover(float d) const { return sat(.5f-d/aa); }
    RGB sky(float x, float y) const {
        float u = x*.29f, v = y*.49f;
        float cool = fall(u-.95f-.13f*s,.88f)*fall(v+1.05f,.84f);
        float warm = fall(u+.97f-.17f*c,.67f)*fall(v-.15f,.8f);
        if (f.night) {
            RGB top = mix(p.plum,p.dusk,.1f);
            RGB base = mix(top,p.night,ramp(-1.f,.67f,v+.21f*u));
            base = mix(base,p.dusk,.47f*cool);
            base = mix(base,p.coral,.22f*warm);
            base = mix(base,p.orchid,.105f*fall(u,.7f)*fall(v,.6f));
            // The same dark trace has to hold its contrast even with the
            // glass completely gone. Let a wide pool of light outlive it.
            float pool = fall(x,1.27f)*fall(y,.79f);
            return mix(base,mix(p.apricot,p.milk,.5f),.94f*(1-f.opacity)*pool);
        }
        RGB top = mix(p.milk,p.coral,.119f);
        RGB base = mix(top,mix(white,p.straw,.38f),ramp(-.47f,.55f,v-.13f*u));
        base = mix(base,mix(p.dusk,white,.24f),.77f*cool);
        return mix(base,mix(p.apricot,p.coral,.19f),.52f*warm);
    }
    RGB pigment(float x, float y) const {
        float u = mix(x/shape.w,x,shape.petals);
        float v = mix(y/shape.h,y,shape.petals);
        float t = v+.16f*u+.08f*s;
        RGB gold{p.sun.r,p.sun.g*1.26f,p.sun.b*1.84f};
        RGB amber{p.sun.r,p.sun.g*.66f,p.sun.b*.72f};
        RGB red{p.coral.r,p.coral.g*.8f,p.coral.b*.8f};
        RGB violet{p.orchid.r*.83f,p.orchid.g*.53f,p.orchid.b*.98f};
        RGB heat = mix(gold,amber,ramp(-.8f,.17f,t));
        heat = mix(heat,red,.94f*ramp(-.24f,.56f,t+.15f*u));
        heat = mix(heat,violet,.42f*ramp(.2f,.9f,t+.04f*c));
        heat = mix(heat,mix(p.sun,amber,.53f),.5f*fall(t+.34f,.63f));
        RGB deep{p.coral.r*.9f, p.coral.g*.36f, p.coral.b*.46f};
        heat = mix(heat,deep,.62f*fall(u-.02f,.44f)*fall(t-.46f,.43f));
        heat = mix(heat,RGB{p.dusk.r*.54f,p.dusk.g*.6f,p.dusk.b},.29f*fall(u-.3f,.74f)*fall(v-.7f,.28f));
        return mix(heat,p.sun,.42f*fall(u+.48f,.36f)*fall(v+.26f,.47f));
    }
    RGB light(float x, float y, float z) const {
        float dx = shape.distance(x+.002f,y)-shape.distance(x-.002f,y);
        float dy = shape.distance(x,y+.002f)-shape.distance(x,y-.002f);
        float norm = 1/max(.00001f,length(dx,dy));
        dx *= norm; dy *= norm;
        float key = (-.46f*dx-.887f*dy)*ramp(.337f,.087f,z);
        float lamp = .72f*dx-.694f*dy;
        float lit = .5f+.5f*key;
        RGB core = pigment(x,y);
        float scale = 1-.24f*f.watch-.22f*f.phone-.26f*f.app+.032f*key;
        float q = shape.depth(x,y,z)/scale;
        RGB edge = mix(p.straw,p.coral,ramp(-.84f,.41f,y+.35f*x));
        edge = mix(edge,p.dusk,.68f*ramp(.23f,.88f,y+.06f*x));
        RGB col = mix(core,edge,.27f*fall(q-.17f,.22f));
        col = mix(col,white,.03f+.032f*lit);
        col = mix(col,mix(p.milk,white,lit),(.59f+.32f*lit)*fall(q-.07f,.132f));
        col = mix(col,white,.58f*fall(q-.077f,.063f));
        col = mix(col,p.milk,.24f*fall(q-.029f,.031f));
        RGB flags = mix(mix(p.ink,p.coral,.24f),mix(p.ink,p.dusk,.52f),ramp(-.42f,.83f,dx+.37f*y));
        col = mix(col,mix(flags,core,.29f),(.063f+.48f*(1-lit))*fall(q-.04f,.019f));
        col = mix(col,mix(flags,core,.25f),(.63f-.22f*key)*fall(q-.009f,.012f));
        col = mix(col,flags,.53f*fall(q,.0044f));
        col = mix(col,white,(.63f+.37f*lit)*fall(q-.021f,.0082f));
        float shine = fall(key-.955f+.023f*c,.193f)+.53f*fall(key+.98f,.129f);
        float spark = fall(lamp-.08f-.24f*s,.227f)+fall(lamp-.94f,.114f);
        col = mix(col,white,sat(.89f*shine+.86f*spark)*fall(q-.014f,.017f));
        col = mix(col,white,.97f*fall(q-.049f,.009f)*sat(.88f*shine+spark));
        col = mix(col,white,.43f*fall(q-.129f,.044f)*ramp(.61f,1.f,key));
        col = mix(col,core,.12f*fall(q-.06f,.019f)*sat(-key+.1f));
        col = mix(col,white,.67f*fall(q-.068f,.011f)*ramp(.63f,1.f,abs(lamp)));
        float glint = fall(q-.023f,.016f)*fall(dx*.54f+dy*.85f-.68f*s,.21f);
        col = mix(col,white,glint*.94f);
        return mix(col,white,.46f*fall(q-.116f,.017f)*fall(dx*.8f-dy*.6f-.57f*c,.28f));
    }
    RGB hardware(RGB col, float y, float d, float alpha) const {
        if (d > .22f) return col;
        RGB orig = col;
        col = mix(col,p.ink,.12f*fall(d-.042f,.08f));
        RGB surf = mix(col,p.milk,.35f+.39f*fall(d+.055f,.058f));
        surf = mix(surf,p.apricot,.24f*sat(.4f+.28f*y));
        surf = mix(surf,p.ink,.36f*fall(d+.012f,.014f));
        surf = mix(surf,white,.88f*fall(d+.02f,.008f));
        return mix(orig,mix(col,surf,cover(d)),alpha);
    }
    RGB behind(RGB col, float x, float y, float d) const {
        if (f.watch > 0) {
            float bandY = abs(y)-(.42f+.58f*f.watch);
            float band = box(x,bandY,.488f+.037f*fall(abs(y)-.84f,.177f),.476f,.124f);
            float reveal = ramp(.12f,.52f,f.watch);
            col = hardware(col,y,band,reveal);
            float shade = .34f*fall(abs(y)-.84f,.174f)+.072f*fall(abs(x)-.34f,.12f);
            col = mix(col,p.ink,reveal*shade*cover(band));
            col = mix(col,white,.41f*fall(abs(x)-.394f,.024f)*reveal*cover(band));
            float crown = box(x-.735f-.099f*f.watch,y+.237f,.087f,.155f,.046f);
            col = hardware(col,y,crown,f.watch);
            col = mix(col,p.ink,(.16f+.078f*cosf(175*y))*f.watch*cover(crown));
            col = hardware(col,y,box(x-.753f,y-.22f,.057f,.165f,.04f),f.watch);
        }
        if (f.phone > 0) {
            float side = min(box(x-.757f,y+.175f,.054f,.172f,.019f),box(x+.762f,abs(y+.33f)-.163f,.044f,.107f,.02f));
            col = hardware(col,y,side,f.phone);
        }
        if (d > 1) return col;
        if (f.night) {
            col = mix(col,p.coral,.21f*fall(d,.38f));
            col = mix(col,p.sun,.19f*fall(d,.25f)*ramp(0,-.75f,y));
        } else {
            float shadow = shape.distance(x-.025f,y-.078f);
            col = mix(col,mix(p.ink,p.coral,.48f),.145f*fall(max(shadow,0.f),.285f));
        }
        col = mix(col,p.ink,.19f*fall(max(shape.distance(x-.012f,y-.043f),0.f),.051f));
        return mix(col,white,(f.night ? .24f : .62f)*fall(d-.045f,.026f)*ramp(.05f,1.f,y)*fall(x+.37f,.52f));
    }
    RGB details(RGB col, float x, float y, float d) const {
        if (f.watch > .73f) {
            float show = ramp(.73f,1.f,f.watch);
            float inset = box(x,y,shape.w-.066f,shape.h-.065f,shape.radius-.06f);
            col = mix(col,p.ink,.25f*show*fall(inset,.008f));
            col = mix(col,white,.65f*show*fall(inset-.016f,.012f));
            float ax = abs(x), ay = abs(y);
            float tick = box(ax,ay-.64f,.013f,.046f,.011f);
            float dots = min(length(ax-.583f,ay-.28f),length(ax-.31f,ay-.561f));
            col = mix(col,p.ink,.6f*show*cover(tick));
            col = mix(col,p.ink,.54f*show*cover(dots-.016f));
        }
        if (f.phone > .46f) {
            float show = ramp(.46f,1.f,f.phone);
            float inset = box(x,y,shape.w-.05f,shape.h-.051f,shape.radius-.038f);
            col = mix(col,p.ink,.29f*show*fall(inset,.008f));
            col = mix(col,white,.58f*show*fall(inset-.011f,.006f));
            float camera = box(x,y+shape.h-.168f,.181f,.049f,.049f);
            col = mix(col,p.ink,.97f*show*cover(camera));
            col = mix(col,white,.38f*show*cover(length(x-.123f,y+shape.h-.16f)-.012f));
            col = mix(col,p.ink,.66f*show*cover(box(x,y-shape.h+.142f,.27f,.013f,.013f)));
        }
        if (f.app > .58f && f.fold < .24f) {
            float show = ramp(.58f,.99f,f.app)*(1-ramp(0,.24f,f.fold));
            float rule = y+shape.h-.273f;
            col = mix(col,p.milk,.39f*show*cover(rule)*cover(d+.031f));
            col = mix(col,p.ink,.29f*show*cover(abs(rule)-.0035f)*ramp(-.04f,-.07f,d));
            for (float offset : {.166f,.288f,.41f}) {
                float dot = length(x+shape.w-offset,y+shape.h-.152f)-.0334f;
                col = mix(col,p.ink,.81f*show*cover(dot));
            }
        }
        return col;
    }
    RGB pixel(float u, float v, float& alpha) const {
        RGB col = sky(u,v);
        if (f.cutout) {
            float d = shape.distance(u,v);
            alpha = cover(d);
            return alpha > 0 ? light(u,v,max(0.f,-d)) : RGB{};
        }
        if (f.opacity > 0 && abs(u) < 3.1f && abs(v) < 2.4f) {
            float x = u/f.zoom, y = v/f.zoom, d = shape.distance(x,y);
            RGB body = d < -.5f*aa ? light(x,y,-d) : behind(col,x,y,d);
            if (abs(d) <= .5f*aa) body = mix(body,light(x,y,max(0.f,-d)),cover(d));
            col = mix(col,details(body,x,y,d),f.opacity);
        }
        // The hairline continues *under* the solid wave, never across its centre.
        if (abs(v) < .07f) {
            float x = abs(u), fade = ramp(.34f,.44f,x)*(1-.64f*ramp(.45f,2.6f,x));
            float core = sat(.5f+(.0036f-abs(v))*f.unit);
            float glow = fall(v,.006f)*.18f + .024f*fall(v,.026f);
            float edge = sat(.5f+(.0027f-abs(v-.0064f))*f.unit);
            float dark = f.night*ramp(.92f,.55f,col.r);
            col = mix(col,white,fade*edge*.8f*(1-dark));
            col = mix(col,mix(p.ink,p.milk,dark),fade*sat(.74f*core+glow));
        }
        return col;
    }
};
}

extern "C" void render(uint8_t* out, int width, int height, const Frame* frame, const Paint* paint) {
    const Scene scene(*frame,*paint);
    atomic<int> row{0};
    vector<thread> crew;
    for (unsigned i = 0; i < clamp(thread::hardware_concurrency(),1u,10u); ++i) {
        crew.emplace_back([&] {
            for (int j; (j = row++) < height;) {
                float y = (j+.5f-frame->centre)/frame->unit;
                for (int i = 0; i < width; ++i) {
                    float x = (i+.5f-.5f*width)/frame->unit, alpha = 1;
                    RGB rgb = scene.pixel(x,y,alpha);
                    float grain = (noise(i,j,2435)+noise(i,j,882))*1.24f+.5f;
                    auto byte = [grain](float v) { return uint8_t(clamp(v*255+grain,0.f,255.f)); };
                    uint8_t* pixel = out+4*(j*width+i);
                    pixel[0] = byte(rgb.r); pixel[1] = byte(rgb.g); pixel[2] = byte(rgb.b);
                    pixel[3] = uint8_t(255*alpha+.5f);
                }
            }
        });
    }
    for (auto& t : crew) t.join();
}
