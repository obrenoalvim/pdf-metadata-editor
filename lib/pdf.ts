import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';

export interface PDFMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords: string[];
  creator?: string;
  producer?: string;
  creationDate?: Date | null;
  modDate?: Date | null;
}

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function isXmpStream(object: PDFObject | undefined): boolean {
  return (
    object instanceof PDFStream &&
    object.dict.lookup(PDFName.of('Type')) === PDFName.of('Metadata')
  );
}

function decodeXml(text: string): string {
  return text.replace(/&(#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, name: string) => {
    if (name[0] !== '#') return XML_ENTITIES[name];
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return String.fromCodePoint(code);
  });
}

function xmpValues(xml: string, tag: string): string[] {
  const element = new RegExp(`<${tag}(?:\\s(?:[^>]*[^>/])?)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  if (!element) return [];
  const content = element[1];
  const items = content.match(/<rdf:li(?:\s[^>]*)?>[\s\S]*?<\/rdf:li>/g) || [content];
  return items.map(item => decodeXml(item.replace(/<[^>]*>/g, '')).trim()).filter(v => v);
}

function readXmp(stream: PDFObject | undefined) {
  try {
    if (!(stream instanceof PDFRawStream)) return {};
    const xml = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    return {
      title: xmpValues(xml, 'dc:title')[0],
      author: xmpValues(xml, 'dc:creator').join(', '),
      subject: xmpValues(xml, 'dc:description')[0],
      keywords: xmpValues(xml, 'pdf:Keywords').join(', '),
    };
  } catch {
    return {};
  }
}

function hasSignedField(context: PDFContext, acroForm: PDFDict): boolean {
  const seen = new Set<PDFDict>();
  const pending: { node: PDFObject | undefined; inheritedType?: PDFObject }[] = [];
  const fields = acroForm.lookup(PDFName.of('Fields'));
  if (fields instanceof PDFArray) fields.asArray().forEach(node => pending.push({ node }));

  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const field = context.lookup(entry.node);
    if (!(field instanceof PDFDict) || seen.has(field)) continue;
    seen.add(field);

    const type = field.lookup(PDFName.of('FT')) ?? entry.inheritedType;
    if (type === PDFName.of('Sig') && field.lookup(PDFName.of('V')) instanceof PDFDict) {
      return true;
    }
    const kids = field.lookup(PDFName.of('Kids'));
    if (kids instanceof PDFArray) {
      kids.asArray().forEach(node => pending.push({ node, inheritedType: type }));
    }
  }
  return false;
}

function detectSignature(pdfDoc: PDFDocument): boolean {
  const perms = pdfDoc.catalog.lookup(PDFName.of('Perms'));
  if (
    perms instanceof PDFDict &&
    ['DocMDP', 'UR3'].some(key => perms.lookup(PDFName.of(key)) instanceof PDFDict)
  ) {
    return true;
  }
  const acroForm = pdfDoc.catalog.lookup(PDFName.of('AcroForm'));
  return acroForm instanceof PDFDict && hasSignedField(pdfDoc.context, acroForm);
}

export async function loadPdfAndExtractMeta(
  arrayBuffer: ArrayBuffer
): Promise<PDFMetadata & { hasXmp: boolean; hasSignature: boolean }> {
  try {
    // updateMetadata defaults to true in pdf-lib, which unconditionally
    // overwrites Producer to "pdf-lib (...)" and ModDate to now as soon as
    // the document is loaded - disable it so reads reflect the real file.
    const pdfDoc = await PDFDocument.load(arrayBuffer, {
      ignoreEncryption: false,
      updateMetadata: false,
    });

    const xmpStream = pdfDoc.catalog.lookup(PDFName.of('Metadata'));
    const xmp = readXmp(xmpStream);

    const title = pdfDoc.getTitle() || xmp.title;
    const author = pdfDoc.getAuthor() || xmp.author;
    const subject = pdfDoc.getSubject() || xmp.subject;
    const keywordsStr = pdfDoc.getKeywords() || xmp.keywords;
    const creator = pdfDoc.getCreator();
    const producer = pdfDoc.getProducer();

    let creationDate: Date | null = null;
    try {
      creationDate = pdfDoc.getCreationDate() || null;
    } catch {
      creationDate = null;
    }

    let modDate: Date | null = null;
    try {
      modDate = pdfDoc.getModificationDate() || null;
    } catch {
      modDate = null;
    }

    const keywords = keywordsStr ? keywordsStr.split(',').map(k => k.trim()).filter(k => k) : [];

    return {
      title: title || '',
      author: author || '',
      subject: subject || '',
      keywords,
      creator: creator || '',
      producer: producer || '',
      creationDate,
      modDate,
      hasXmp: isXmpStream(xmpStream),
      hasSignature: detectSignature(pdfDoc),
    };
  } catch (error) {
    if (error instanceof Error && error.message.includes('encrypted')) {
      throw new Error('ENCRYPTED');
    }
    throw error;
  }
}

interface RawInfoDict {
  set: (key: unknown, value: unknown) => void;
  delete: (key: unknown) => void;
}

// getInfoDict() is marked private in pdf-lib's types but is the same method
// its own setTitle()/setKeywords()/etc. call at runtime.
function getRawInfoDict(pdfDoc: PDFDocument): RawInfoDict {
  return (pdfDoc as unknown as { getInfoDict(): RawInfoDict }).getInfoDict();
}

function unlinkXmp(object: PDFObject, context: PDFContext): void {
  if (object instanceof PDFStream) {
    unlinkXmp(object.dict, context);
  } else if (object instanceof PDFArray) {
    object.asArray().forEach(item => unlinkXmp(item, context));
  } else if (object instanceof PDFDict) {
    object.entries().forEach(([key, value]) => {
      if (key === PDFName.of('Metadata') && isXmpStream(context.lookup(value))) {
        object.delete(key);
      } else {
        unlinkXmp(value, context);
      }
    });
  }
}

function removeXmp(context: PDFContext): void {
  const objects = context.enumerateIndirectObjects();
  objects.forEach(([, object]) => unlinkXmp(object, context));
  objects.forEach(([ref, object]) => {
    if (isXmpStream(object)) context.delete(ref);
  });
}

function removeUnreachable(context: PDFContext): void {
  const { Root, Info, ID, Encrypt } = context.trailerInfo;
  const pending: (PDFObject | undefined)[] = [Root, Info, ID, Encrypt];
  const visited = new Set<PDFRef>();
  while (pending.length > 0) {
    const object = pending.pop();
    if (object instanceof PDFRef) {
      if (!visited.has(object)) {
        visited.add(object);
        pending.push(context.lookup(object));
      }
    } else if (object instanceof PDFStream) {
      pending.push(object.dict);
    } else if (object instanceof PDFDict) {
      for (const value of object.values()) pending.push(value);
    } else if (object instanceof PDFArray) {
      for (const item of object.asArray()) pending.push(item);
    }
  }
  context.enumerateIndirectObjects().forEach(([ref]) => {
    if (!visited.has(ref)) context.delete(ref);
  });
}

export async function applyMetadata(
  arrayBuffer: ArrayBuffer,
  meta: PDFMetadata
): Promise<Uint8Array> {
  try {
    const pdfDoc = await PDFDocument.load(arrayBuffer, {
      ignoreEncryption: false,
      updateMetadata: false,
    });

    // pdf-lib's setKeywords() joins with spaces, which collides with the
    // comma-separated format loadPdfAndExtractMeta() reads back, so the
    // Info entries are written directly.
    const textEntries: [string, string | undefined][] = [
      ['Title', meta.title],
      ['Author', meta.author],
      ['Subject', meta.subject],
      ['Keywords', meta.keywords?.join(', ')],
      ['Creator', meta.creator],
      ['Producer', meta.producer],
    ];
    textEntries.forEach(([key, value]) => {
      if (value) {
        getRawInfoDict(pdfDoc).set(PDFName.of(key), PDFHexString.fromText(value));
      } else if (value === '') {
        getRawInfoDict(pdfDoc).delete(PDFName.of(key));
      }
    });
    if (meta.creationDate) {
      pdfDoc.setCreationDate(meta.creationDate);
    } else if (meta.creationDate === null) {
      getRawInfoDict(pdfDoc).delete(PDFName.of('CreationDate'));
    }
    if (meta.modDate) {
      pdfDoc.setModificationDate(meta.modDate);
    } else if (meta.modDate === null) {
      getRawInfoDict(pdfDoc).delete(PDFName.of('ModDate'));
    }

    removeXmp(pdfDoc.context);
    removeUnreachable(pdfDoc.context);

    const pdfBytes = await pdfDoc.save();
    return pdfBytes;
  } catch (error) {
    if (error instanceof Error && error.message.includes('encrypted')) {
      throw new Error('ENCRYPTED');
    }
    throw error;
  }
}
