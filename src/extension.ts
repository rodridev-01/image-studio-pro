import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import sharp from 'sharp';

export function activate(context: vscode.ExtensionContext) {
    let disposable = vscode.commands.registerCommand('image-studio-pro.abrirEditor', async (uri: vscode.Uri, uris?: vscode.Uri[]) => {
        const listaImagenes = uris && uris.length > 0 ? uris : (uri ? [uri] : []);

        if (listaImagenes.length === 0) {
            vscode.window.showErrorMessage('Selección vacía: Haz clic derecho sobre una o más imágenes en el explorador para editarlas.');
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'devImageStudio',
            listaImagenes.length > 1 ? `Optimizar ${listaImagenes.length} imágenes` : 'Optimizar Imagen',
            vscode.ViewColumn.Two,
            {
                enableScripts: true,
                localResourceRoots: [vscode.Uri.file(path.dirname(listaImagenes[0].fsPath))]
            }
        );

        const promesasDatos = listaImagenes.map(async (imgUri) => {
            const rutaOriginal = imgUri.fsPath;
            const stats = fs.statSync(rutaOriginal);
            let resolucion = 'Dim. desconocidas';
            try {
                const meta = await sharp(rutaOriginal).metadata();
                if (meta.width && meta.height) {
                    resolucion = `${meta.width} × ${meta.height} px`;
                }
            } catch (e) {
            }

            return {
                nombre: path.basename(rutaOriginal),
                webviewUri: panel.webview.asWebviewUri(imgUri).toString(),
                pesoBytes: stats.size,
                pesoOriginal: (stats.size / 1024).toFixed(2) + ' KB',
                rutaCompleta: rutaOriginal,
                resolucion
            };
        });

        const datosArchivos = await Promise.all(promesasDatos);
        panel.webview.html = obtenerHtmlWebview(datosArchivos);

        panel.webview.onDidReceiveMessage(
            async (message) => {
                switch (message.command) {
                    case 'calcularPreviewDinamica': {
                        const { rutaCompleta, ancho, formato, calidad } = message.datos;
                        try {
                            let pipeline = sharp(rutaCompleta);

                            const anchoInt = parseInt(ancho, 10);
                            if (!isNaN(anchoInt) && anchoInt > 0) {
                                pipeline = pipeline.resize({
                                    width: anchoInt,
                                    withoutEnlargement: true
                                });
                            }

                            const configCalidad = { quality: Math.min(100, Math.max(1, parseInt(calidad, 10) || 80)) };
                            if (formato === 'jpeg' || formato === 'jpg') pipeline = pipeline.jpeg(configCalidad);
                            else if (formato === 'webp') pipeline = pipeline.webp(configCalidad);
                            else if (formato === 'avif') pipeline = pipeline.avif(configCalidad);
                            else if (formato === 'png') pipeline = pipeline.png();

                            const buffer = await pipeline.toBuffer();
                            const pesoEstimado = (buffer.length / 1024).toFixed(2) + ' KB';

                            panel.webview.postMessage({
                                command: 'resultadoPreview',
                                datos: { rutaCompleta, pesoEstimado, bytesEstimados: buffer.length, error: false }
                            });
                        } catch (err) {
                            panel.webview.postMessage({
                                command: 'resultadoPreview',
                                datos: { rutaCompleta, pesoEstimado: 'Error', bytesEstimados: 0, error: true }
                            });
                        }
                        break;
                    }

                    case 'procesarLote': {
                        const { ancho, formato, calidad } = message.datos;
                        const total = datosArchivos.length;
                        let completados = 0;

                        try {
                            const batchSize = 4;
                            for (let i = 0; i < total; i += batchSize) {
                                const bloque = datosArchivos.slice(i, i + batchSize);

                                const promesasBloque = bloque.map(async (archivo) => {
                                    const rutaOriginal = archivo.rutaCompleta;
                                    const extensionNueva = formato === 'jpeg' ? 'jpg' : formato;
                                    const directorio = path.dirname(rutaOriginal);
                                    const nombreSinExt = path.basename(rutaOriginal, path.extname(rutaOriginal));

                                    const anchoInt = parseInt(ancho, 10);
                                    const esAnchoValido = !isNaN(anchoInt) && anchoInt > 0;

                                    let pipeline = sharp(rutaOriginal);
                                    let sufijoAncho = '-optimized';

                                    if (esAnchoValido) {
                                        const metadata = await pipeline.metadata();
                                        const anchoOriginal = metadata.width || 0;

                                        if (anchoOriginal > 0 && anchoInt < anchoOriginal) {
                                            sufijoAncho = `-${anchoInt}px`;
                                            pipeline = pipeline.resize({
                                                width: anchoInt,
                                                withoutEnlargement: true
                                            });
                                        } else {
                                            sufijoAncho = anchoOriginal > 0 ? `-${anchoOriginal}px` : '-optimized';
                                        }
                                    }

                                    let rutaDestino = path.join(directorio, `${nombreSinExt}${sufijoAncho}.${extensionNueva}`);

                                    let contador = 1;
                                    while (fs.existsSync(rutaDestino)) {
                                        rutaDestino = path.join(directorio, `${nombreSinExt}${sufijoAncho}(${contador}).${extensionNueva}`);
                                        contador++;
                                    }

                                    const configCalidad = { quality: Math.min(100, Math.max(1, parseInt(calidad, 10) || 80)) };
                                    if (formato === 'jpeg') pipeline = pipeline.jpeg(configCalidad);
                                    else if (formato === 'webp') pipeline = pipeline.webp(configCalidad);
                                    else if (formato === 'avif') pipeline = pipeline.avif(configCalidad);
                                    else if (formato === 'png') pipeline = pipeline.png();

                                    await pipeline.toFile(rutaDestino);

                                    completados++;
                                    const porcentaje = Math.round((completados / total) * 100);
                                    panel.webview.postMessage({
                                        command: 'actualizarProgreso',
                                        datos: { porcentaje, actual: completados, total }
                                    });
                                });

                                await Promise.all(promesasBloque);
                            }

                            vscode.window.showInformationMessage(`¡Proceso completado! Se optimizaron las ${total} imágenes con éxito.`);
                            panel.dispose();
                        } catch (error: any) {
                            vscode.window.showErrorMessage(`No se pudo procesar el lote: ${error.message}`);
                        }
                        break;
                    }
                }
            },
            undefined,
            context.subscriptions
        );
    });

    context.subscriptions.push(disposable);
}

function obtenerHtmlWebview(archivos: any[]): string {
    return `
        <!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <style>
                body {
                    font-family: var(--vscode-font-family, sans-serif);
                    padding: 20px;
                    color: var(--vscode-foreground);
                    background-color: var(--vscode-editor-background);
                }
                .container {
                    display: flex;
                    flex-direction: column;
                    gap: 20px;
                    max-width: 650px;
                    margin: 0 auto;
                }
                .card {
                    background: var(--vscode-welcomePage-tileBackground, rgba(0, 0, 0, 0.2));
                    border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.1));
                    border-radius: 8px;
                    padding: 20px;
                    box-sizing: border-box;
                }
                .preview-container {
                    display: grid;
                    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
                    gap: 12px;
                    max-height: 280px;
                    overflow-y: auto;
                    border: 1px dashed var(--vscode-textSeparator-foreground, rgba(255,255,255,0.15));
                    padding: 12px;
                    border-radius: 6px;
                    background: var(--vscode-editor-inactiveSelectionBackground, rgba(0,0,0,0.1));
                }
                .preview-item {
                    text-align: center;
                    font-size: 11px;
                    background: var(--vscode-editor-background);
                    border: 1px solid var(--vscode-widget-border, transparent);
                    padding: 10px;
                    border-radius: 6px;
                    display: flex;
                    flex-direction: column;
                    justify-content: space-between;
                }
                img {
                    max-width: 100%;
                    height: 80px;
                    object-fit: contain;
                    border-radius: 4px;
                    margin-bottom: 6px;
                }
                .control-group {
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                    margin-bottom: 15px;
                }
                label {
                    font-size: 12px;
                    font-weight: 600;
                    color: var(--vscode-foreground);
                    opacity: 0.9;
                }
                .label-desc {
                    font-size: 11px;
                    font-weight: normal;
                    color: var(--vscode-descriptionForeground);
                    margin-top: 2px;
                }
                input, select, button {
                    padding: 10px;
                    background: var(--vscode-input-background);
                    color: var(--vscode-input-foreground);
                    border: 1px solid var(--vscode-input-border, rgba(255,255,255,0.1));
                    border-radius: 4px;
                    font-size: 13px;
                }
                input[type="range"] {
                    padding: 0;
                }
                input:focus, select:focus {
                    outline: 1px solid var(--vscode-focusBorder);
                }
                button {
                    background: var(--vscode-button-background);
                    color: var(--vscode-button-foreground);
                    cursor: pointer;
                    border: none;
                    font-weight: 600;
                    width: 100%;
                    margin-top: 10px;
                    transition: background 0.15s ease;
                }
                button:hover {
                    background: var(--vscode-button-hoverBackground);
                }
                button:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                }
                .info-resolucion {
                    font-size: 10px;
                    color: var(--vscode-descriptionForeground);
                    margin: 3px 0;
                }
                .info-peso {
                    font-size: 11px;
                    margin: 2px 0;
                    color: var(--vscode-descriptionForeground);
                }
                .ahorro {
                    font-weight: bold;
                    font-size: 12px;
                    margin-top: 4px;
                }
                .progress-bar-container {
                    display: none;
                    width: 100%;
                    background-color: var(--vscode-toolbar-hoverBackground, rgba(255,255,255,0.1));
                    border-radius: 4px;
                    margin-top: 15px;
                    overflow: hidden;
                }
                .progress-bar {
                    width: 0%;
                    height: 6px;
                    background-color: var(--vscode-progressBar-background, #007acc);
                    transition: width 0.2s ease;
                }
                .progress-text {
                    font-size: 12px;
                    text-align: center;
                    margin-top: 8px;
                    color: var(--vscode-descriptionForeground);
                    display: none;
                }
            </style>
        </head>
        <body>
            <div class="container">
                <h2 style="margin-bottom:0; font-weight:500;">DevImage Studio Pro</h2>
                <p style="margin-top:4px; margin-bottom:10px; font-size:12px; color:var(--vscode-descriptionForeground);"> Configure los parámetros de salida para sus archivos. </p>
                
                <div class="card">
                    <label style="margin-bottom: 8px; display:block;">Imágenes seleccionadas (${archivos.length})</label>
                    <div class="preview-container">
                        ${archivos.map((arr) => `
                            <div class="preview-item" data-ruta="${arr.rutaCompleta}" data-pesobytes="${arr.pesoBytes}">
                                <div>
                                    <img src="${arr.webviewUri}">
                                    <div style="text-overflow: ellipsis; overflow: hidden; white-space: nowrap; font-weight: 500;" title="${arr.nombre}">${arr.nombre}</div>
                                    <div class="info-resolucion">${arr.resolucion}</div>
                                </div>
                                <div>
                                    <div class="info-peso">Original: ${arr.pesoOriginal}</div>
                                    <div class="info-peso">Estimado: <span class="calc-desp" style="font-weight:500;">Calculando...</span></div>
                                    <div class="ahorro calc-ahorro">--</div>
                                </div>
                            </div>
                        `).join('')}
                    </div>

                    <div class="control-group" style="margin-top:20px;">
                        <label for="ancho">Ancho máximo (px)</label>
                        <input type="number" id="ancho" placeholder="Ej. 1200 (Opcional)" min="1">
                        <div class="label-desc">Se mantendrá la relación de aspecto original. Las imágenes más pequeñas no se agrandarán.</div>
                    </div>
                    
                    <div class="control-group">
                        <label for="formato">Formato de destino</label>
                        <select id="formato">
                            <option value="webp">WebP (.webp) — Recomendado para Web</option>
                            <option value="avif">AVIF (.avif) — Máxima compresión</option>
                            <option value="jpeg">JPEG (.jpg) — Compatibilidad heredada</option>
                            <option value="png">PNG (.png) — Sin pérdida / Transparencias</option>
                        </select>
                    </div>

                    <div class="control-group" id="groupCalidad">
                        <div style="display: flex; justify-content: space-between; align-items: center;">
                            <label for="calidad">Calidad de compresión</label>
                            <span id="valCalidad" style="font-size: 12px; font-weight: bold; color: var(--vscode-textLink-foreground);">80%</span>
                        </div>
                        <input type="range" id="calidad" min="1" max="100" value="80">
                    </div>

                    <button id="btnProcesar">Optimizar y guardar imágenes</button>

                    <div class="progress-bar-container" id="pBarContainer">
                        <div class="progress-bar" id="pBar"></div>
                    </div>
                    <div class="progress-text" id="pText">Preparando lote...</div>
                </div>
            </div>

            <script>
                const vscode = acquireVsCodeApi();
                const listaArchivosJson = ${JSON.stringify(archivos)};
                
                const inputAncho = document.getElementById('ancho');
                const selectFormato = document.getElementById('formato');
                const inputCalidad = document.getElementById('calidad');
                const valCalidad = document.getElementById('valCalidad');
                const groupCalidad = document.getElementById('groupCalidad');
                const btnProcesar = document.getElementById('btnProcesar');
                
                const pBarContainer = document.getElementById('pBarContainer');
                const pBar = document.getElementById('pBar');
                const pText = document.getElementById('pText');

                let debounceTimer;

                const estadoPrevio = vscode.getState();
                if (estadoPrevio) {
                    if (estadoPrevio.ancho !== undefined) inputAncho.value = estadoPrevio.ancho;
                    if (estadoPrevio.formato !== undefined) selectFormato.value = estadoPrevio.formato;
                    if (estadoPrevio.calidad !== undefined) {
                        inputCalidad.value = estadoPrevio.calidad;
                        valCalidad.innerText = estadoPrevio.calidad + "%";
                    }
                    verificarVisibilidadCalidad(selectFormato.value);
                }

                function guardarEstado() {
                    vscode.setState({
                        ancho: inputAncho.value,
                        formato: selectFormato.value,
                        calidad: inputCalidad.value
                    });
                }

                function verificarVisibilidadCalidad(formato) {
                    groupCalidad.style.display = (formato === 'png') ? 'none' : 'flex';
                }

                function resetearTextosCalculando() {
                    document.querySelectorAll('.preview-item').forEach(item => {
                        item.querySelector('.calc-desp').innerText = "Calculando...";
                        item.querySelector('.calc-desp').style.color = "var(--vscode-descriptionForeground)";
                        item.querySelector('.calc-ahorro').innerText = "--";
                        item.querySelector('.calc-ahorro').style.color = "var(--vscode-descriptionForeground)";
                    });
                }

                selectFormato.addEventListener('change', () => {
                    verificarVisibilidadCalidad(selectFormato.value);
                    guardarEstado();
                    resetearTextosCalculando();
                    dispararPreviewDebounced();
                });

                inputCalidad.addEventListener('input', () => {
                    valCalidad.innerText = inputCalidad.value + "%";
                    guardarEstado();
                    dispararPreviewDebounced();
                });
                
                inputAncho.addEventListener('input', () => {
                    if (inputAncho.value < 0) inputAncho.value = '';
                    guardarEstado();
                    resetearTextosCalculando();
                    dispararPreviewDebounced();
                });

                function dispararPreviewDebounced() {
                    clearTimeout(debounceTimer);
                    debounceTimer = setTimeout(() => {
                        dispararPreviewDinamica();
                    }, 300);
                }

                function dispararPreviewDinamica() {
                    listaArchivosJson.forEach(archivo => {
                        vscode.postMessage({
                            command: 'calcularPreviewDinamica',
                            datos: {
                                rutaCompleta: archivo.rutaCompleta,
                                ancho: inputAncho.value,
                                formato: selectFormato.value,
                                calidad: inputCalidad.value
                            }
                        });
                    });
                }

                window.addEventListener('message', event => {
                    const mensaje = event.data;
                    switch (mensaje.command) {
                        case 'resultadoPreview': {
                            const { rutaCompleta, pesoEstimado, bytesEstimados, error } = mensaje.datos;
                            const items = document.querySelectorAll('.preview-item');
                            items.forEach(item => {
                                if(item.getAttribute('data-ruta') === rutaCompleta) {
                                    const ahorroElement = item.querySelector('.calc-ahorro');
                                    const despElement = item.querySelector('.calc-desp');

                                    if (error || bytesEstimados === 0) {
                                        despElement.innerText = "No soportado";
                                        despElement.style.color = "var(--vscode-testing-iconFailed, #f85149)";
                                        ahorroElement.innerText = "Error";
                                        ahorroElement.style.color = "var(--vscode-testing-iconFailed, #f85149)";
                                        return; 
                                    }

                                    despElement.innerText = pesoEstimado;
                                    despElement.style.color = "var(--vscode-foreground)";
                                    
                                    const bytesOriginales = parseInt(item.getAttribute('data-pesobytes'));
                                    const ahorroPorcentaje = ((bytesOriginales - bytesEstimados) / bytesOriginales) * 100;
                                    
                                    if(ahorroPorcentaje >= 0) {
                                        ahorroElement.innerText = "Reducido -" + ahorroPorcentaje.toFixed(1) + "%";
                                        ahorroElement.style.color = "var(--vscode-testing-iconPassed, #3fb950)";
                                    } else {
                                        ahorroElement.innerText = "Incrementado +" + Math.abs(ahorroPorcentaje).toFixed(1) + "%";
                                        ahorroElement.style.color = "var(--vscode-testing-iconFailed, #f85149)";
                                    }
                                }
                            });
                            break;
                        }
                        case 'actualizarProgreso': {
                            const { porcentaje, actual, total } = mensaje.datos;
                            pBarContainer.style.display = 'block';
                            pText.style.display = 'block';
                            pBar.style.width = porcentaje + '%';
                            pText.innerText = "Procesando imágenes: " + actual + " de " + total + " (" + porcentaje + "%)";
                            break;
                        }
                    }
                });

                dispararPreviewDinamica();

                btnProcesar.addEventListener('click', () => {
                    btnProcesar.disabled = true;
                    inputAncho.disabled = true;
                    selectFormato.disabled = true;
                    inputCalidad.disabled = true;
                    btnProcesar.innerText = "Procesando lote...";
                    
                    vscode.postMessage({
                        command: 'procesarLote',
                        datos: {
                            ancho: inputAncho.value,
                            formato: selectFormato.value,
                            calidad: inputCalidad.value
                        }
                    });
                });
            </script>
        </body>
        </html>
    `;
}

export function deactivate() { }