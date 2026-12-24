import json,math,sys
def run(name,drop_joker=True):
    W=[]
    for w in json.load(open(name+'.json',encoding='utf-8'))['elements']:
        t=w['tags']
        if t.get('sport') not in('motor','motor;rallycross') : continue
        if name=='loheac' and 'rallycross' not in t.get('sport',''): continue
        W.append((w['id'],t.get('name',''),t.get('surface'),[(p['lat'],p['lon']) for p in w['geometry']]))
    lat0=W[0][3][0][0]; k=111320*math.cos(math.radians(lat0))
    d=lambda a,b: math.hypot((a[0]-b[0])*111320,(a[1]-b[1])*k)
    ln=lambda g: sum(d(a,b) for a,b in zip(g,g[1:]))
    by={}
    for w in W: by.setdefault(w[3][0],[]).append(w)
    found=[]
    def go(path,end,start):
        for w in by.get(end,[]):
            if w in path: continue
            if w[3][-1]==start: found.append(path+[w])
            else: go(path+[w],w[3][-1],start)
    # some pieces share a middle point: cut every piece at shared points
    from collections import Counter
    c=Counter(p for w in W for p in set(w[3])); cut=[]
    for w in W:
        cur=[w[3][0]]
        for i,p in enumerate(w[3][1:],1):
            cur.append(p)
            if c[p]>1 or i==len(w[3])-1: cut.append((w[0],w[1],w[2],cur)); cur=[p]
    by.clear()
    for w in cut: by.setdefault(w[3][0],[]).append(w)
    for w in cut:
        if w[3][-1] not in by: print('  dead end after',w[0],w[1],w[2],round(ln(w[3])))
    seen=set()
    for s in cut:
        n=len(found); go([s],s[3][-1],s[3][0])
        for f in found[n:]:
            key=frozenset(id(x) for x in f)
            if key in seen: f.clear()
            seen.add(key)
    found=[f for f in found if f]
    print(name,'loops:',len(found))
    for f in found:
        L=sum(ln(w[3]) for w in f); g=sum(ln(w[3]) for w in f if w[2] in('gravel','dirt'))
        pts=[p for w in f for p in w[3][:-1]]
        xs=[p[1]*k for p in pts]; ys=[p[0]*111320 for p in pts]
        print(' len %.0f m, loose %.0f%%, joker %s, points %d, box %.0f x %.0f m'%(L,100*g/L,any('oker' in w[1] for w in f),len(pts),max(xs)-min(xs),max(ys)-min(ys)))
        print('  ',' > '.join('%s %.0f'%(w[2],ln(w[3])) for w in f))
run('holjes-osm')   # run from this folder
