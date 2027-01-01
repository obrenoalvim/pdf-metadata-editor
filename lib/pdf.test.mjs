import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFNull, PDFRef, PDFString, StandardFonts } from 'pdf-lib';
import { applyMetadata, loadPdfAndExtractMeta } from './pdf.ts';

const XMP_AUTHOR = 'Zuleide Inventada';

const xmpPacket = (author = XMP_AUTHOR) => `<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF><rdf:Description>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Contas &amp; Prazos</rdf:li></rdf:Alt></dc:title>
<dc:creator><rdf:Seq><rdf:li>${author}</rdf:li><rdf:li>Tobias Ficticio</rdf:li></rdf:Seq></dc:creator>
<dc:description><rdf:Alt><rdf:li xml:lang="x-default">Resumo</rdf:li></rdf:Alt></dc:description>
<pdf:Keywords>nota fiscal, teste</pdf:Keywords>
</rdf:Description></rdf:RDF></x:xmpmeta>`;

const emptyFields = {
  title: '',
  author: '',
  subject: '',
  keywords: [],
  creator: '',
  producer: '',
  creationDate: null,
  modDate: null,
};

function addXmp(doc, { xml = xmpPacket(), compressed = false } = {}) {
  const dict = { Type: 'Metadata', Subtype: 'XML' };
  const stream = compressed ? doc.context.flateStream(xml, dict) : doc.context.stream(xml, dict);
  return doc.context.register(stream);
}

async function makePdf(setup = () => {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage();
  doc.addPage();
  setup(doc);
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

const withCatalogXmp = (options) => (doc) =>
  doc.catalog.set(PDFName.of('Metadata'), addXmp(doc, options));

function everyByte(data) {
  const raw = Buffer.from(data).toString('latin1');
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(([, body]) => {
    try {
      return inflateSync(Buffer.from(body, 'latin1')).toString('latin1');
    } catch {
      return '';
    }
  });
  return raw + streams.join('');
}

const loadSaved = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });

const infoKeys = (doc) =>
  doc
    .getInfoDict()
    .keys()
    .map((key) => key.asString());

for (const compressed of [false, true]) {
  test(`removes the XMP author from every byte (compressed: ${compressed})`, async () => {
    const input = await makePdf(withCatalogXmp({ compressed }));
    assert.ok(everyByte(input).includes(XMP_AUTHOR));

    const output = await applyMetadata(input, emptyFields);

    assert.ok(!everyByte(output).includes(XMP_AUTHOR));
    assert.equal((await loadPdfAndExtractMeta(output)).hasXmp, false);
    assert.equal((await loadSaved(output)).getPageCount(), 2);
  });
}

test('removes XMP attached to pages, images and nested dictionaries', async () => {
  const input = await makePdf((doc) => {
    const image = doc.context.register(
      doc.context.stream('x', {
        Type: 'XObject',
        Subtype: 'Image',
        Metadata: addXmp(doc, { xml: xmpPacket('Autor da Imagem') }),
      }),
    );
    const page = doc.getPage(0).node;
    page.set(PDFName.of('Metadata'), addXmp(doc, { compressed: true }));
    page.set(PDFName.of('Extra'), doc.context.obj({ Image: image }));
    doc.getPage(1).node.set(PDFName.of('Metadata'), PDFString.of('keep me'));
  });

  const output = await applyMetadata(input, emptyFields);

  assert.ok(!everyByte(output).includes(XMP_AUTHOR));
  assert.ok(!everyByte(output).includes('Autor da Imagem'));
  const saved = await loadSaved(output);
  assert.ok(saved.getPage(1).node.has(PDFName.of('Metadata')));
});

test('fills missing fields from XMP and undoes entities', async () => {
  const meta = await loadPdfAndExtractMeta(await makePdf(withCatalogXmp({ compressed: true })));

  assert.equal(meta.hasXmp, true);
  assert.equal(meta.title, 'Contas & Prazos');
  assert.equal(meta.author, `${XMP_AUTHOR}, Tobias Ficticio`);
  assert.equal(meta.subject, 'Resumo');
  assert.deepEqual(meta.keywords, ['nota fiscal', 'teste']);
});

test('prefers Info over XMP', async () => {
  const input = await makePdf((doc) => {
    doc.setTitle('Do Info');
    doc.setAuthor('Autora do Info');
    withCatalogXmp()(doc);
  });

  const meta = await loadPdfAndExtractMeta(input);

  assert.equal(meta.title, 'Do Info');
  assert.equal(meta.author, 'Autora do Info');
});

test('opens a PDF with broken XMP', async () => {
  const badFilter = await makePdf((doc) => {
    const stream = doc.context.stream('not deflate', { Type: 'Metadata', Filter: 'FlateDecode' });
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(stream));
  });
  const badXml = await makePdf(withCatalogXmp({ xml: '<dc:title><rdf:li>&#99999999;</dc:title>' }));

  for (const input of [badFilter, badXml]) {
    const meta = await loadPdfAndExtractMeta(input);
    assert.equal(meta.title, '');
    assert.equal(meta.hasXmp, true);
  }
});

test('deletes Info entries for empty fields and cleared dates', async () => {
  const input = await makePdf((doc) => {
    doc.setTitle('t');
    doc.setAuthor('a');
    doc.setSubject('s');
    doc.setKeywords(['k']);
    doc.setCreator('c');
    doc.setProducer('p');
    doc.setCreationDate(new Date('2024-01-02T03:04:00Z'));
    doc.setModificationDate(new Date('2024-01-02T03:04:00Z'));
  });

  const output = await applyMetadata(input, emptyFields);

  assert.deepEqual(infoKeys(await loadSaved(output)), []);
});

test('removes an old Info dictionary that nothing points to', async () => {
  const input = await makePdf((doc) => {
    doc.context.register(doc.context.obj({ Author: PDFString.of(XMP_AUTHOR) }));
    doc.setAuthor('Autora Atual');
  });
  assert.ok(everyByte(input).includes(XMP_AUTHOR));

  const output = await applyMetadata(input, emptyFields);

  assert.ok(!everyByte(output).includes(XMP_AUTHOR));
});

test('keeps fonts, images, form fields and attachments', async () => {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage();
  doc.addPage();
  page.drawText('Texto', { font: await doc.embedFont(StandardFonts.Helvetica) });
  page.drawImage(await doc.embedPng(png));
  const field = doc.getForm().createTextField('nome');
  field.setText('Valor do campo');
  field.addToPage(page);
  await doc.attach(Buffer.from('conteudo do anexo'), 'anexo.txt');
  const input = await doc.save();

  const output = await applyMetadata(input, emptyFields);

  const saved = await loadSaved(output);
  assert.equal(saved.getPageCount(), 2);
  assert.equal(saved.getForm().getTextField('nome').getText(), 'Valor do campo');
  assert.ok(everyByte(output).includes('conteudo do anexo'));
});

test('walks 20,000 chained dictionaries without overflowing the stack', async () => {
  const input = await makePdf((doc) => {
    let next = doc.context.register(doc.context.obj({ End: PDFString.of('fim da cadeia') }));
    for (let i = 0; i < 20000; i++) {
      next = doc.context.register(doc.context.obj({ Next: next }));
    }
    doc.catalog.set(PDFName.of('Chain'), next);
  });

  const output = await applyMetadata(input, emptyFields);

  assert.ok(everyByte(output).includes('fim da cadeia'));
});

test('round-trips keywords containing spaces', async () => {
  const keywords = ['nota fiscal', 'ano novo'];

  const output = await applyMetadata(await makePdf(), { ...emptyFields, keywords });

  assert.deepEqual((await loadPdfAndExtractMeta(output)).keywords, keywords);
});

const signatureValue = (doc) => doc.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite' });

const withAcroForm = (fields, extra = {}) => (doc) =>
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: fields(doc), ...extra }));

const detectsSignature = async (input) => (await loadPdfAndExtractMeta(input)).hasSignature;

test('detects a signed field', async () => {
  const input = await makePdf(
    withAcroForm((doc) => [
      doc.context.register(doc.context.obj({ FT: 'Sig', T: 'Assinatura', V: signatureValue(doc) })),
    ]),
  );

  assert.equal(await detectsSignature(input), true);
});

test('detects a signature in Kids with FT inherited from the parent', async () => {
  const input = await makePdf(
    withAcroForm((doc) => {
      const kid = doc.context.register(doc.context.obj({ T: 'Assinante', V: signatureValue(doc) }));
      return [doc.context.register(doc.context.obj({ FT: 'Sig', Kids: [kid] }))];
    }),
  );

  assert.equal(await detectsSignature(input), true);
});

test('detects a document certified with Perms DocMDP', async () => {
  const input = await makePdf((doc) =>
    doc.catalog.set(PDFName.of('Perms'), doc.context.obj({ DocMDP: signatureValue(doc) })),
  );

  assert.equal(await detectsSignature(input), true);
});

test('does not flag an empty signature field, even with SigFlags set', async () => {
  const input = await makePdf(
    withAcroForm(
      (doc) => [doc.context.register(doc.context.obj({ FT: 'Sig', T: 'Vazio' }))],
      { SigFlags: 3 },
    ),
  );

  assert.equal(await detectsSignature(input), false);
});

test('does not flag a form with only text fields', async () => {
  const input = await makePdf((doc) => {
    doc.getForm().createTextField('nome').setText('Valor');
  });

  assert.equal(await detectsSignature(input), false);
});

test('does not flag a PDF without a form', async () => {
  assert.equal(await detectsSignature(await makePdf()), false);
});

test('does not fail on a malformed form', async () => {
  const cyclic = await makePdf((doc) => {
    const field = doc.context.register(doc.context.obj({ FT: 'Tx', T: 'ciclo' }));
    doc.context.lookup(field).set(PDFName.of('Kids'), doc.context.obj([field]));
    doc.catalog.set(
      PDFName.of('AcroForm'),
      doc.context.obj({ Fields: [field, PDFNull, PDFRef.of(999, 0)] }),
    );
  });
  const noFields = await makePdf(withAcroForm(() => [], {}));
  const notArray = await makePdf((doc) =>
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: PDFNull })),
  );

  for (const input of [cyclic, noFields, notArray]) {
    assert.equal(await detectsSignature(input), false);
  }
});
