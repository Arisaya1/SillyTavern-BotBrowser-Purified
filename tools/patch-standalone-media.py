# Patch the prebuilt Standalone bundle (browser.html) to use the extension's shared
# extra-media logic (window.BotBrowserMedia, modules/services/cardMedia.js).
# Every anchor must occur exactly once; minified names (Dy, Rre, fxe, Sq, us, Pn, l, b)
# belong to the current build and must be re-checked after a rebuild.
import os
import sys

# Usage: python tools/patch-standalone-media.py [path/to/browser.html]   (run on an unpatched bundle)
path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'browser.html')
s = open(path, encoding='utf-8', newline='').read()
assert '__bbMediaProcess' not in s, 'already patched'


def rep(old, new):
    global s
    n = s.count(old)
    assert n == 1, (old[:90], n)
    s = s.replace(old, new)


INLINE = r'''  <script>/* Purified fork: "Include extra media" on import. The logic lives in the extension (modules/services/cardMedia.js),
     exposed on the SillyTavern page as window.BotBrowserMedia; these wrappers never throw, so a missing API leaves imports unchanged. */
(function(){
  window.__bbMediaApi=function(){
    var w=[window.parent,window.opener,window];
    for(var i=0;i<w.length;i++){try{if(w[i]&&w[i].BotBrowserMedia)return w[i].BotBrowserMedia;}catch(e){}}
    return null;
  };
  window.__bbMediaProcess=async function(blob,card){
    var none={blob:blob,galleryHandled:false,note:""};
    var api=window.__bbMediaApi();
    if(!api||!blob||typeof blob.arrayBuffer!=="function")return none;
    try{
      var r=await api.processBytes(new Uint8Array(await blob.arrayBuffer()),card||{});
      if(!r||!r.changed)return none;
      var rep=r.report||{};
      return {blob:new Blob([r.bytes],{type:blob.type||"image/png"}),galleryHandled:!!rep.galleryHandled,note:String(rep.note||"")};
    }catch(e){console.warn("[Bot Browser] extra media step failed, importing card unchanged",e);return none;}
  };
})();</script>
'''
if '\r\n' in s:
    INLINE = INLINE.replace('\n', '\r\n')

# 1. helpers before the bundle
rep('  <script type="module" crossorigin>', INLINE + '  <script type="module" crossorigin>')

# 2. import pipeline (Dy): apply the per-card choice to the final PNG before it is posted
rep('c=n:c=await zre(n,i);const d=new File([c],',
    'c=n:c=await zre(n,i);const __bbm=await window.__bbMediaProcess(c,e);c=__bbm.blob;const d=new File([c],')
# the media step already downloaded (or deliberately dropped) gallery media
rep('const x=Rre(e,g);', 'const x=__bbm.galleryHandled?[]:Rre(e,g);')
rep('return{kind:"character",fileName:m.file_name}', 'return{kind:"character",fileName:m.file_name,mediaNote:__bbm.note}')
# detail-view import toast reports the media result
rep('x("Imported character",`${$.name} was imported into SillyTavern.`)',
    'x("Imported character",`${$.name} was imported into SillyTavern.${Hr.mediaNote?" "+Hr.mediaNote:""}`)')
# same for the "Import new / Update existing" dialog
rep('a("Updated character",`${W.name} was updated in SillyTavern.`):s("Imported character",`${r.name} was imported into SillyTavern.`)',
    'a("Updated character",`${W.name} was updated in SillyTavern.${oe.mediaNote?" "+oe.mediaNote:""}`):s("Imported character",`${r.name} was imported into SillyTavern.${oe.mediaNote?" "+oe.mediaNote:""}`)')

# 3. components (module scope, next to the settings row component `us`)
COMPONENTS = (
    'function BbMediaToggle({card:e}){const t=window.__bbMediaApi&&window.__bbMediaApi(),k=t&&e?t.cardKey(e):"",'
    '[r,n]=b.useState(null),[s,o]=b.useState(()=>t&&e?t.getChoice(e):!0);'
    'b.useEffect(()=>{if(!t||!e){n(null);return}let a=!1;try{n(t.detect(e)),o(t.getChoice(e))}catch{}'
    'Promise.resolve(t.detectAsync(e)).then(i=>{a||n(i)}).catch(()=>{});return()=>{a=!0}},[k,e]);'
    'if(!t||!r||!r.hasAny)return null;'
    'return l.jsxs("label",{className:"flex cursor-pointer items-center gap-2 rounded-md border border-border/50 bg-card/30 px-2.5 py-1.5 text-xs",'
    'title:"On: keep the card\'s custom CSS, images and audio/video, and save its images into the character\'s SillyTavern gallery. Off: strip them on import.",'
    'children:[l.jsx(Sq,{checked:s,onCheckedChange:a=>{o(a);try{t.setChoice(e,a)}catch{}}}),'
    'l.jsx("span",{className:"shrink-0 font-medium text-foreground",children:"Include extra media"}),'
    'l.jsx("span",{className:"min-w-0 truncate text-[11px] text-muted-foreground",children:r.summary})]})}'
    'function BbMediaDefaultSetting(){const t=window.__bbMediaApi&&window.__bbMediaApi(),[r,n]=b.useState(()=>t?t.getDefault():!0);'
    'if(!t)return null;'
    'return l.jsx(Pn,{title:"Importing",description:"What happens to a card\'s custom CSS, inline images, audio/video and gallery images when you import it.",'
    'children:l.jsx(us,{label:"Import extra media by default",description:"Keep them and save the card\'s images into the character\'s SillyTavern gallery so they work offline. Turn off to strip them. Each card\'s detail view can override this.",'
    'checked:r,onCheckedChange:a=>{n(a);try{t.setDefault(a)}catch{}}})})}'
)
rep('function us({label:e,description:t,checked:r,onCheckedChange:n,disabled:s=!1}){',
    COMPONENTS + 'function us({label:e,description:t,checked:r,onCheckedChange:n,disabled:s=!1}){')

# 4. detail view: toggle row under the action buttons (O = the raw card that import uses)
rep('"Chat"]})]}),(M||fn)&&', '"Chat"]})]}),!ee&&l.jsx(BbMediaToggle,{card:O}),(M||fn)&&')

# 5. settings: global default
rep('onCheckedChange:P=>o({blurCards:P})})]})', 'onCheckedChange:P=>o({blurCards:P})})]}),l.jsx(BbMediaDefaultSetting,{})')

open(path, 'w', encoding='utf-8', newline='').write(s)
print('patched', path)
