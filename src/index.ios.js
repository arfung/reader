import View from './common/view';

function postMessage(event, params = {}) {
	window.webkit.messageHandlers.textHandler.postMessage({ event, params });
}

function log(data) {
	window.webkit.messageHandlers.logHandler.postMessage(data);
}

function base64ToBytes(base64) {
	const text = atob(base64);
	const length = text.length;
	const bytes = new Uint8Array(length);
	for (let i = 0; i < length; i++) {
		bytes[i] = text.charCodeAt(i);
	}
	return bytes;
}

function decodeBase64(base64) {
	const decoder = new TextDecoder();
	return decoder.decode(base64ToBytes(base64));
}

// Saves made while stepping through the undo history are reported as such, so that the app stores annotations which
// it already considers deleted
let replayingHistory = false;

function replayHistory(callback) {
	replayingHistory = true;
	try {
		callback();
	}
	finally {
		replayingHistory = false;
	}
}

window.createView = (options) => {
	log("Create " + options.type + " view");
	const annotations = JSON.parse(decodeBase64(options.annotations));
	log("Loaded " + annotations.length + " annotations");

	// Standalone Reading Mode ('sdt') displays only the SDT pack and has no file URL
	let url = options.url ? new URL(options.url).toString() : undefined;
	delete options.annotations;
	delete options.url;
	// The page has no base stylesheet, so text annotations would use the browser's serif default
	document.body.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif';
	window._view = new View({
		...options,
		platform: 'ios',
		annotations: annotations,
		container: document.getElementById('view'),
		penActive: false,
		data: { url },
		onInitialized: () => {
			postMessage('onViewContentInitialized');
		},
		// Standalone Reading Mode only, when the SDT pack couldn't be displayed
		onInitializeFailed: () => {
			postMessage('onViewContentInitializeFailed');
		},
		// Standalone Reading Mode figure crops. Reply with setPageRegionImages.
		onRequestPageRegionImages: ({ requestID, pageIndex, rects, scale }) => {
			postMessage('onRequestPageRegionImages', { requestID, pageIndex, rects, scale });
		},
		onSaveAnnotations: (annotations) => {
			for (let annotation of annotations) {
				let saved = savedAnnotations.get(annotation.id) || [];
				saved.push(comparableAnnotation(annotation));
				savedAnnotations.set(annotation.id, saved.slice(-20));
			}
			// Undoing the creation of an annotation saves nothing, and an error thrown here would stop all further saving
			if (!annotations.length) {
				return;
			}
			postMessage('onSaveAnnotations', { annotations, history: replayingHistory });

			if (annotations[0].type == "note") {
				window._view.selectAnnotations([annotations[0].id]);
				// The PDF view opens the popup of a new note only for a mouse, so ask for it, to let the comment be typed
				if (options.type === 'pdf') {
					window._view._view?._openAnnotationPopup?.();
				}
			}
		},
		onSetOutline: (outline) => {
			postMessage('onSetOutline', { outline });
		},
		onChangeUndoHistory: ({ undoSteps, redoSteps }) => {
			postMessage('onChangeUndoHistory', { canUndo: undoSteps.length > 0, canRedo: redoSteps.length > 0 });
		},
		// PDF only
		onRequestPassword: () => {
			postMessage('onRequestPassword');
		},
		onInitThumbnails: (thumbnails) => {
			postMessage('onInitThumbnails', { thumbnails });
		},
		onRenderThumbnail: (thumbnail) => {
			postMessage('onRenderThumbnail', { thumbnail });
		},
		onRenderAnnotationImage: ({ id, image }) => {
			postMessage('onRenderAnnotationImage', { id, image });
		},
		onSetPageLabels: (pageLabels) => {
			postMessage('onSetPageLabels', { pageLabels });
		},
		// The PDF view can delete annotations itself, for example by completely erasing ink
		onDeleteAnnotations: (ids) => {
			if (ids.length) {
				postMessage('onDeleteAnnotations', { ids });
			}
		},
		onSelectAnnotations: (ids) => {
			postMessage('onSelectAnnotations', { ids });
			window._view.selectAnnotations(ids);
		},
		onSetSelectionPopup: (params) => {
			postMessage('onSetSelectionPopup', params);
		},
		onSetAnnotationPopup: (params) => {
			if (options.type === 'pdf' && params?.annotation?.type === 'text') {
				// The app's popover would cover a text annotation while it's being typed into.
				// Focus is set after the popup, so check once the tap has been handled.
				let id = params.annotation.id;
				setTimeout(() => {
					let pdfView = window._view._view;
					// The textarea stays the active element after the keyboard is dismissed,
					// so also require the document to hold focus.
					let editing = pdfView?.getFocusedTextAnnotationID?.() === id
						&& pdfView._iframeWindow?.document.hasFocus();
					if (editing) {
						postMessage('onSetAnnotationPopup', { hide: true });
					}
					else {
						postMessage('onSetAnnotationPopup', params);
					}
				});
				return;
			}
			postMessage('onSetAnnotationPopup', params);
		},
		onOpenLink: (url) => {
			postMessage('onOpenLink', { url });
		},
		onFindResult: (result) => {
			postMessage('onFindResult', result);
		},
		onChangeViewState: (state) => {
			postMessage('onChangeViewState', { state });
		},
		onChangeViewStats: (stats) => {
			postMessage('onChangeViewStats', { stats });
		},
		onBackdropTap: () => {
			postMessage('onBackdropTap');
		}
	});
};

window.setContainerInsets = (options) => {
	log("Set container insets: " + JSON.stringify(options));
	const style = document.documentElement.style;
	style.setProperty('--safe-area-inset-top', (options.top || 0) + 'px');
	// Height at the top which the app's interface covers and the content scrolls under
	window._view.setTopInset(options.contentTop || 0);
	style.setProperty('--safe-area-inset-right', (options.right || 0) + 'px');
	style.setProperty('--safe-area-inset-bottom', (options.bottom || 0) + 'px');
	style.setProperty('--safe-area-inset-left', (options.left || 0) + 'px');
};

window.setTool = (options) => {
	log("Set tool: " + options.type + "; color: " + options.color);
	window._view.setTool(options);
};

// Whether only a pen annotates, leaving fingers to scroll
window.setPenExclusive = (options) => {
	log("Set pen exclusive: " + options.penExclusive);
	window._view.setPenExclusive(options.penExclusive);
};

// Whether the app draws pen strokes itself and hands them over with addInkStroke. PDF only.
// Returns how many CSS pixels a PDF point takes up.
window.setNativeInk = (options) => {
	log("Set native ink: " + options.nativeInk);
	return window._view.setNativeInk(options.nativeInk);
};

window.getPointSize = () => window._view.getPointSize();

window.addInkStroke = (options) => window._view.addInkStroke(options.points);

window.clearTool = () => {
	log("Clear tool");
	window._view.setTool();
};

function comparableAnnotation(annotation) {
	// The app keeps position numbers with 3 decimal places
	let position = JSON.stringify(annotation.position || {}, (key, value) => (
		typeof value === 'number' ? Math.round(value * 1000) / 1000 : value
	));
	return JSON.stringify([
		annotation.type,
		annotation.color || '',
		annotation.comment || '',
		annotation.text || '',
		annotation.pageLabel || '',
		annotation.sortIndex,
		!!annotation.readOnly,
		(annotation.tags || []).map(tag => tag.name + '|' + (tag.color || '')),
		// Key order differs between the two sides
		JSON.stringify(Object.entries(JSON.parse(position)).sort((a, b) => (a[0] > b[0]) - (a[0] < b[0])))
	]);
}

// States of annotations which this view saved recently. The app stores them with a delay, so one can come back after
// the user already changed the annotation again (e.g. while typing), and applying it would take the change back.
let savedAnnotations = new Map();

function isSameAsCurrent(annotation) {
	let current = window._view._annotationManager._annotations.find(x => x.id === annotation.id);
	if (!current) {
		return false;
	}
	let comparable = comparableAnnotation(annotation);
	return comparableAnnotation(current) === comparable || !!savedAnnotations.get(annotation.id)?.includes(comparable);
}

window.updateAnnotations = (options) => {
	const deletions = JSON.parse(decodeBase64(options.deletions));
	const insertions = JSON.parse(decodeBase64(options.insertions));
	const modifications = JSON.parse(decodeBase64(options.modifications));

	if (deletions.length > 0) {
		log("Delete: " + JSON.stringify(deletions));
		window._view.unsetAnnotations(deletions);
	}
	// The app sends back every annotation it stores, including the ones this view just saved (and again after they are
	// synced). Applying those would only drop the undo history of the annotation, so skip them.
	let updates = [...insertions, ...modifications].filter(annotation => !isSameAsCurrent(annotation));
	if (updates.length > 0) {
		log("Add/Update: " + JSON.stringify(updates));
		window._view.setAnnotations(updates);
	}
};

window.search = (options) => {
	const term = decodeBase64(options.term);
	log("Search document: " + term);
	window._view.find({ query: term, highlightAll: true, caseSensitive: false, entireWord: false });
};

window.select = (options) => {
	log("Select: " + options.key);
	window._view.selectAnnotations([options.key]);
	window._view.navigate({ annotationID: options.key });
};

window.navigate = (options) => {
	const decodedLocation = JSON.parse(decodeBase64(options.location));
	log("Show location: " + JSON.stringify(decodedLocation));
	window._view.navigate(decodedLocation);
};

window.setSDTPack = (options) => {
	log("Set SDT pack: v" + options.packVersion + " schema " + options.schemaMajorVersion);
	window._view.setSDTPack({
		bytes: base64ToBytes(options.bytes),
		packVersion: options.packVersion,
		schemaMajorVersion: options.schemaMajorVersion,
	});
};

window.setAppearance = (options) => {
	log("Set appearance: lineHeight=" + options.lineHeight + "; pageWidth=" + options.pageWidth);
	window._view.setAppearance(options);
};

window.sdtAnchorToPosition = async (options) => {
	const anchor = JSON.parse(decodeBase64(options.anchor));
	const position = await window._view.sdtAnchorToPosition(anchor);
	postMessage('onSDTPosition', { requestID: options.requestID, position });
};

// Enables/disables Reading Mode, which displays the document's structured text as reflowable HTML over the base view.
// Requires the SDT pack. Responds with whether Reading Mode is actually enabled afterwards (false if the SDT is
// unavailable). Only highlight, underline, and note tools work in Reading Mode; others fall back to the pointer tool.
window.setReadingModeEnabled = async (options) => {
	log("Set Reading Mode enabled: " + options.enabled);
	try {
		await window._view.setReadingModeEnabled(options.enabled);
	}
	catch (error) {
		log("Reading Mode unavailable: " + error);
	}
	postMessage('onReadingModeEnabled', { requestID: options.requestID, enabled: window._view.readingModeEnabled });
};

// Standalone Reading Mode: answers onRequestPageRegionImages with one image data URL per requested rect, in the same
// order ('' for a rect that couldn't be rendered). Rects are in PDF page coordinates; render at `scale` pixels per
// point.
window.setPageRegionImages = (options) => {
	log("Set page region images: " + options.requestID);
	window._view.setPageRegionImages(options.requestID, options.images);
};

window.createAnnotationFromSDT = async (options) => {
	const params = JSON.parse(decodeBase64(options.params));
	log("Create annotation from SDT: " + params.type);
	const annotation = await window._view.createAnnotationFromSDT(params);
	postMessage('onCreateAnnotationFromSDT', { requestID: options.requestID, annotation });
};

window.getReadAloudSegments = async (options) => {
	log("Get Read Aloud segments: " + options.granularity);
	const segments = await window._view.getReadAloudSegments(options.granularity);
	postMessage('onReadAloudSegments', { requestID: options.requestID, segments });
};

window.getReadAloudStartBlockIndex = async (options) => {
	let blockIndex = null;
	try {
		blockIndex = await window._view.getVisibleBlockIndex();
	}
	catch (error) {
		log("Read Aloud start block index unavailable: " + error);
	}
	postMessage('onReadAloudStartBlockIndex', { requestID: options.requestID, blockIndex });
};

// Maps a source position (the selector the app got for a text selection) to an SDT position, so Read Aloud can start at
// the selected sentence. Requires the SDT pack, so it's called once the app has handed it over.
window.sourceToSDTPosition = async (options) => {
	const source = JSON.parse(decodeBase64(options.position));
	let position = null;
	try {
		position = await window._view.sourceToSDTPosition(source);
	}
	catch (error) {
		log("SDT position for source position unavailable: " + error);
	}
	postMessage('onSourceSDTPosition', { requestID: options.requestID, position });
};



// Creates the Read Aloud highlight session annotation, or resizes/restyles it when `params.id` is provided. The app
// keeps the session state (including the annotation id) and stores the annotation only when the session ends, so the
// resulting annotation is reported back to it.
window.setReadAloudAnnotation = async (options) => {
	const params = JSON.parse(decodeBase64(options.params));
	log("Set Read Aloud annotation: " + params.type);
	let annotation = null;
	try {
		annotation = await window._view.setReadAloudAnnotation(params);
	}
	catch (error) {
		log("Read Aloud annotation unavailable: " + error);
	}
	// Always respond, the app waits for the response to keep track of the session.
	postMessage('onReadAloudAnnotation', { requestID: options.requestID, annotation });
};

// Removes the Read Aloud highlight session annotation from the document (discarded session).
window.unsetReadAloudAnnotation = (options) => {
	log("Unset Read Aloud annotation: " + options.key);
	window._view.unsetAnnotations([options.key]);
};

window.setReadAloudSpotlight = async (options) => {
	const anchor = options.anchor ? JSON.parse(decodeBase64(options.anchor)) : null;
	log("Set Read Aloud spotlight: " + (anchor ? JSON.stringify(anchor) : "clear"));
	const position = anchor ? await window._view.sdtAnchorToPosition(anchor) : null;
	window._view.setReadAloudSpotlight(position);
};

window.undo = () => {
	log("Undo");
	replayHistory(() => window._view.undo());
	// The view drops its selection on undo without notifying
	postMessage('onSelectAnnotations', { ids: [] });
};

window.redo = () => {
	log("Redo");
	replayHistory(() => window._view.redo());
	postMessage('onSelectAnnotations', { ids: [] });
};

// PDF only

window.enterPassword = (options) => {
	const password = decodeBase64(options.password);
	log("Enter password");
	window._view.enterPassword(password);
};

window.setPageLabels = (options) => {
	const pageLabels = JSON.parse(decodeBase64(options.pageLabels));
	window._view.setPageLabels(pageLabels);
};

window.renderThumbnails = (pageIndexes, options) => {
	window._view.renderThumbnails(pageIndexes, options);
};

window.renderAnnotationImages = (ids) => {
	window._view.renderAnnotationImages(ids);
};

window.navigateBack = () => {
	window._view.navigateBack();
};

window.navigateForward = () => {
	window._view.navigateForward();
};

// scrollMode: 0 - vertical, 1 - horizontal. spreadMode: 0 - single pages, 1 - spreads starting with an odd page,
// 2 - spreads starting with an even page (the first page stays alone).
window.setLayout = (options) => {
	log("Set layout: " + JSON.stringify(options));
	let pdfView = window._view._view;
	let stats = window._view._baseViewStats || {};
	if (Number.isInteger(options.scrollMode) && options.scrollMode !== stats.scrollMode) {
		window._view.setScrollMode(options.scrollMode);
	}
	if (Number.isInteger(options.spreadMode) && options.spreadMode !== stats.spreadMode) {
		window._view.setSpreadMode(options.spreadMode);
	}
	// fitting: 'page-width', 'page-fit' or 'auto'. Applied only when asked to, so a stored zoom isn't replaced on load.
	if (options.fitting === 'page-fit') {
		pdfView.zoomPageHeight?.();
	}
	else if (options.fitting === 'auto') {
		pdfView.zoomAuto?.();
	}
	else if (options.fitting === 'page-width') {
		pdfView.zoomPageWidth?.();
	}
};

// Changes the font size of a text annotation and refits its box to the text, like the font size slider of the desktop
// reader does. Goes through the annotation manager, so that the change can be undone and is saved back to the app.
window.setTextAnnotationFontSize = (options) => {
	let annotation = window._view._annotationManager._annotations.find(x => x.id === options.id);
	if (!annotation || annotation.type !== 'text' || !(options.fontSize > 0)) {
		return;
	}
	let position = { ...annotation.position, fontSize: options.fontSize };
	let pdfView = window._view._view;
	if (pdfView?.adjustTextAnnotationPosition) {
		position = pdfView.adjustTextAnnotationPosition({ comment: annotation.comment, position });
	}
	window._view.updateAnnotations([{ id: annotation.id, sortIndex: annotation.sortIndex, position }]);
};

// Merges ink annotations of one page and color into a single annotation. The merged annotation is saved and the
// originals are deleted through the usual callbacks.
window.mergeAnnotations = (ids) => {
	try {
		window._view._saveImmediately(() => window._view._annotationManager.mergeAnnotations(ids));
	}
	catch (e) {
		log("Merge failed: " + e);
	}
};

// Notify when iframe is loaded
postMessage('onInitialized');
