// PDF.js is bundled locally; opening a document makes no CDN requests.
const readers=[...document.querySelectorAll('[data-pdf-src]')];
for(const reader of readers) {
  const status=reader.querySelector('[data-reader-status]');
  const canvas=reader.querySelector('canvas');
  const stage=reader.querySelector('[data-reader-stage]');
  const placeholder=reader.querySelector('[data-reader-placeholder]');
  const previous=reader.querySelector('[data-page-prev]');
  const next=reader.querySelector('[data-page-next]');
  const input=reader.querySelector('[data-page-number]');
  const total=reader.querySelector('[data-page-total]');
  const zoom=reader.querySelector('[data-reader-zoom]');
  let pdf,pageNumber=1,rendering=false,pending=false;
  const updateControls=()=>{
    previous.disabled=!pdf||rendering||pageNumber<=1;
    next.disabled=!pdf||rendering||pageNumber>=pdf.numPages;
    input.disabled=!pdf||rendering;zoom.disabled=!pdf||rendering;
  };
  async function renderPage() {
    if(!pdf) return;
    if(rendering){pending=true;return;}
    rendering=true;updateControls();
    try {
      do {
        pending=false;
        status.textContent=`正在显示第 ${pageNumber} 页…`;
        const page=await pdf.getPage(pageNumber);
        const natural=page.getViewport({scale:1});
        const scale=zoom.value==='fit'?Math.max(.1,(stage.clientWidth-36)/natural.width):Number(zoom.value);
        const viewport=page.getViewport({scale});
        const pixelScale=Math.min(window.devicePixelRatio||1,2,Math.sqrt(16000000/(viewport.width*viewport.height)));
        canvas.width=Math.ceil(viewport.width*pixelScale);canvas.height=Math.ceil(viewport.height*pixelScale);
        canvas.style.width=`${viewport.width}px`;canvas.style.height=`${viewport.height}px`;
        await page.render({canvasContext:canvas.getContext('2d'),viewport,transform:[pixelScale,0,0,pixelScale,0,0],background:'#ffffff'}).promise;
        canvas.hidden=false;placeholder.hidden=true;
        canvas.setAttribute('aria-label',`${reader.dataset.pdfTitle}，第 ${pageNumber} 页，共 ${pdf.numPages} 页`);
        input.value=String(pageNumber);total.textContent=String(pdf.numPages);
        status.textContent=`第 ${pageNumber} / ${pdf.numPages} 页`;
      } while(pending);
    } catch(error) {
      canvas.hidden=true;placeholder.hidden=false;
      status.textContent='当前页面无法显示，请使用上方“独立打开”或“下载 PDF”。';
    } finally {rendering=false;updateControls();}
  }
  function goTo(number) {
    if(!pdf||rendering) return;
    pageNumber=Math.max(1,Math.min(pdf.numPages,Number.isFinite(number)?Math.trunc(number):1));
    stage.scrollTop=0;stage.scrollLeft=0;renderPage();
  }
  previous.addEventListener('click',()=>goTo(pageNumber-1));
  next.addEventListener('click',()=>goTo(pageNumber+1));
  reader.querySelector('[data-page-form]').addEventListener('submit',event=>{event.preventDefault();goTo(Number(input.value));});
  input.addEventListener('change',()=>goTo(Number(input.value)));
  zoom.addEventListener('change',renderPage);
  let resizeTimer;
  window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(zoom.value==='fit')renderPage();},150);});
  try {
    const pdfjs=await import('/vendor/pdfjs/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/pdf.worker.mjs';
    pdf=await pdfjs.getDocument({url:reader.dataset.pdfSrc,cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',wasmUrl:'/vendor/pdfjs/wasm/',iccUrl:'/vendor/pdfjs/iccs/',isEvalSupported:false}).promise;
    input.max=String(pdf.numPages);total.textContent=String(pdf.numPages);
    await renderPage();
  } catch(error) {
    status.textContent='阅读器暂时无法加载，请使用上方“独立打开”或“下载 PDF”。';
    updateControls();
  }
}
