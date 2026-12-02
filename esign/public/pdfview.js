import * as pdfjsLib from '/vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';

/**
 * PDF 각 쪽을 container 안에 그린다. 쪽마다 { el, ptW, ptH } 를 돌려준다.
 * 서명 칸 위치는 쪽 크기에 대한 비율(%)로 얹으므로 화면 크기가 바뀌어도 맞는다.
 */
export async function renderPdf(container, source) {
  const pdf = await pdfjsLib.getDocument({ ...source, isEvalSupported: false }).promise;
  container.innerHTML = '';
  const maxW = Math.min(container.clientWidth || 820, 820);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: (maxW / base.width) * dpr });
    const wrap = document.createElement('div');
    wrap.className = 'page';
    wrap.style.width = `${maxW}px`;
    wrap.dataset.page = String(i - 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const no = document.createElement('div');
    no.className = 'pno';
    no.textContent = `${i} / ${pdf.numPages}`;
    wrap.append(canvas, no);
    container.append(wrap);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    pages.push({ el: wrap, ptW: base.width, ptH: base.height });
  }
  return pages;
}
