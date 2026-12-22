# Patch the prebuilt Standalone bundle (browser.html) to add the Isekai Zero and JanitorAI
# sources. The API code is not duplicated: an inline helper (window.__bbExtSources) loads the
# Classic UI service modules (modules/services/isekaiZeroApi.js, janitorAiApi.js) with a
# same-origin dynamic import() and returns their transformed cards, which the bundle then
# normalizes, renders, sanitizes and imports like any other source.
#
# Every anchor must occur the expected number of times; minified names (la, e0, fs, Jw, K2, Fne,
# es, Io, f1) belong to the current build and must be re-checked after a rebuild.
#
# Usage: python tools/patch-standalone-sources.py [path/to/browser.html]
# Idempotent: a bundle that already contains the patch is left unchanged.
import os
import sys

path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'browser.html')
s = open(path, encoding='utf-8', newline='').read()
if '__bbExtSources' in s:
    print('already patched', path)
    sys.exit(0)


def rep(old, new, count=1):
    global s
    n = s.count(old)
    assert n == count, (old[:90], n)
    s = s.replace(old, new)


INLINE = r'''  <script>/* Purified fork: Isekai Zero + JanitorAI sources. The API logic lives in the extension's Classic UI
     service modules (modules/services/*.js), loaded here with a same-origin import(); they use the same
     proxy chain (plugin -> SillyTavern /proxy -> relays) as the Classic UI. */
(function(){
  var mods={};
  function load(file){
    if(!mods[file]){
      mods[file]=import(new URL("./modules/services/"+file,document.baseURI).href).catch(function(e){delete mods[file];throw e;});
    }
    return mods[file];
  }
  // janitorAiApi.js keeps paging state at module level; run its calls one at a time.
  var janitorQueue=Promise.resolve();
  function serial(fn){var p=janitorQueue.then(fn,fn);janitorQueue=p.catch(function(){});return p;}
  function compact(o){var r={};for(var k in o){var v=o[k];if(v===""||v===null||v===undefined)continue;r[k]=v;}return r;}
  var CURSOR="janitorai-mirror:";
  async function searchIsekai(o){
    var m=await load("isekaiZeroApi.js");
    var page=Math.max(1,Number(o.page)||1);
    var r=await m.searchIsekaiZeroCharacters({search:o.search||"",sort:o.sort||"trending",page:page,pageSize:m.ISEKAIZERO_PAGE_SIZE,nsfw:!o.hideNsfw});
    return {cards:(r.characters||[]).map(m.transformIsekaiZeroCard),paging:{hasMore:!!r.hasMore,nextPage:page+1}};
  }
  async function searchJanitor(o){
    var m=await load("janitorAiApi.js");
    return serial(async function(){
      var page=Math.max(1,Number(o.page)||1),q=String(o.search||"").trim(),sort=o.sort||"relevance",nsfw=!o.hideNsfw,r;
      if(page===1){
        r=await m.searchJanitorCharacters({search:q,sort:sort,nsfw:nsfw});
      }else{
        // Later pages come from the JannyAI mirror; the cursor carries the last mirror page.
        var c=String(o.cursor||""),last=c.indexOf(CURSOR)===0?parseInt(c.slice(CURSOR.length),10):NaN;
        if(!isFinite(last))last=q?page-1:Math.max(0,page-2);
        var st=m.janitorApiState;
        st.mode="mirror";st.mirrorPage=last;st.hasMore=true;st.lastSearch=q;st.lastSort=sort;st.lastNsfw=nsfw;
        r=await m.loadMoreJanitorCharacters();
      }
      return {cards:(r.characters||[]).map(m.transformJanitorCard),paging:{hasMore:!!r.hasMore,nextPage:page+1,nextCursor:CURSOR+m.janitorApiState.mirrorPage}};
    });
  }
  async function detailIsekai(card){
    var m=await load("isekaiZeroApi.js");
    return compact(m.transformFullIsekaiZeroCharacter(await m.getIsekaiZeroCharacter(card.id)));
  }
  async function detailJanitor(card){
    var m=await load("janitorAiApi.js"),bundle;
    try{bundle=await m.getJanitorCharacter(card.id,{name:card.name||""});}
    catch(e){
      // janitorai.com and the JannyAI detail page both unreachable: keep the public profile from the list payload.
      console.warn("[Bot Browser] JanitorAI detail unavailable, using the public profile:",e&&e.message||e);
      bundle={janitor:{id:card.id,name:card.name,description:card.website_description||card.description||"",tags:card.tags||[],
        avatar:card.avatar_url||"",creator_name:card.creator&&card.creator!=="Unknown"?card.creator:"",creator_id:card.creatorId||"",is_nsfw:!!card.possibleNsfw},janny:null,definitionSource:"none"};
    }
    var full=m.transformFullJanitorCharacter(bundle);
    return compact(Object.assign(full,{id:String(card.id),service:"janitorai",sourceService:"janitorai",isJanitorAI:true,isLiveApi:true}));
  }
  window.__bbExtSources={
    ids:["isekaizero","janitorai"],
    search:function(id,o){return id==="janitorai"?searchJanitor(o||{}):searchIsekai(o||{});},
    detail:function(id,card){return id==="janitorai"?detailJanitor(card||{}):detailIsekai(card||{});}
  };
})();</script>
'''
if '\r\n' in s:
    INLINE = INLINE.replace('\n', '\r\n')

# 1. helpers before the bundle
rep('  <script type="module" crossorigin>', INLINE + '  <script type="module" crossorigin>')

# 2. source registry: two "Regular" tiles after Saucepan.ai (same shape as the neighbouring tiles)
rep('{id:"saucepan",name:"Saucepan.ai",icon:"Globe",imageUrl:F3,category:"characters",characterGroup:"regular",available:!0,description:"Browse Saucepan.ai cards"}',
    '{id:"saucepan",name:"Saucepan.ai",icon:"Globe",imageUrl:F3,category:"characters",characterGroup:"regular",available:!0,description:"Browse Saucepan.ai cards"}'
    ',{id:"isekaizero",name:"Isekai Zero",icon:"Globe",imageUrl:"https://www.isekaizero.ai/favicon.png",category:"characters",characterGroup:"regular",available:!0,description:"Browse Isekai Zero characters"}'
    ',{id:"janitorai",name:"JanitorAI",icon:"Globe",imageUrl:"https://ella.janitorai.com/hotlink-ok/favicon-32x32.png",category:"characters",characterGroup:"regular",available:!0,description:"Browse JanitorAI characters (JannyAI mirror when janitorai.com is unreachable)"}')

# 3. Search All: the fan-out list (x5) and its source picker are built from e0
rep('"botify","joyland","spicychat","saucepan"],ow=new Set(e0)',
    '"botify","joyland","spicychat","saucepan","isekaizero","janitorai"],ow=new Set(e0)')
# scope aliases: "janitorai" now names its own source instead of JannyAI
rep('janny:"jannyai",janitor:"jannyai",janitorai:"jannyai",jannyai:"jannyai",joyland:"joyland",risu:',
    'janny:"jannyai",janitor:"jannyai",janitorai:"janitorai",isekai:"isekaizero",isekaizero:"isekaizero",jannyai:"jannyai",joyland:"joyland",risu:')

# 4. browse/search/paging dispatcher (fs): e=source id, _=query, S=creator query, i=page, d=cursor,
#    h=sort, p=hide NSFW, m=tags, g=source filters
rep('case"botify":{const G=h||f1.FEATURED',
    'case"isekaizero":case"janitorai":{const G=await window.__bbExtSources.search(e,{search:_,page:i,cursor:d,sort:h,hideNsfw:p});'
    'let U=G.cards||[];return S&&(U=U.filter(Y=>es(Y,S))),m.length>0&&(U=U.filter(Y=>Io(Y,m,!!g.matchAnyTags))),{cards:U,paging:G.paging}}'
    'case"botify":{const G=h||f1.FEATURED')

# 5. detail hydration (Jw): full description/tags/creator for the detail view and import
rep('if((r==="botify"||t.isBotify)&&',
    'if((r==="isekaizero"||t.isIsekaiZero||r==="janitorai"||t.isJanitorAI)&&(t.id||e.id))try{'
    'const i=await window.__bbExtSources.detail(r==="janitorai"||t.isJanitorAI?"janitorai":"isekaizero",{...t,id:t.id||e.id,name:t.name||e.name});'
    'if(i)return{...t,...i,name:i.name||e.name,creator:i.creator||e.creator}'
    '}catch(i){console.error("[Bot Browser] "+r+" full card failed:",i)}'
    'if((r==="botify"||t.isBotify)&&')

# 6. per-source sort menu (K2); the first entry is the default
rep('botify:[{value:"exploreSort:desc"',
    'isekaizero:[{value:"trending",label:"Trending"},{value:"mostLike",label:"Most Liked"},{value:"publishedAt",label:"Newest"},{value:"random",label:"Random"}],'
    'janitorai:[{value:"relevance",label:"Popular"},{value:"latest",label:"Newest"},{value:"tokens_desc",label:"Most Tokens"}],'
    'botify:[{value:"exploreSort:desc"')

# 7. display names (card source badge, detail header)
rep('case"botify":return"Botify.ai";', 'case"isekaizero":return"Isekai Zero";case"janitorai":return"JanitorAI";case"botify":return"Botify.ai";', count=2)

open(path, 'w', encoding='utf-8', newline='').write(s)
print('patched', path)
