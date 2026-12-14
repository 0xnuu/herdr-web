import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { setTimeout as settle } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('../mini-terminal.js', import.meta.url), 'utf8');
const vendor = readFileSync(new URL('../vendor/xterm/xterm.min.js', import.meta.url), 'utf8');
const binding = source.slice(source.indexOf('  function bindTerminalKeyboardInput('), source.indexOf('  function initTerminal()'));
// Execute the shipped xterm input handler, including its keydown/composed guard.
const inputBody = vendor.match(/_inputEvent\(e\)\{(.*?)\}resize\(e,t\)/)[1];
function fixture(fix = true, captureKeypress = false) {
  const dom = new JSDOM('<textarea></textarea>');
  const textarea = dom.window.document.querySelector('textarea');
  const output = [];
  const listeners = [];
  const emit = text => { output.push(text); listeners.forEach(fn => fn(text)); };
  const core = { _keyDownSeen: false, _keyPressHandled: false,
    optionsService: { rawOptions: { screenReaderMode: false } },
    coreService: { triggerDataEvent: emit }, cancel() {} };
  const nativeInput = vm.runInNewContext('(function(e){' + inputBody + '})');
  textarea.addEventListener('keydown', () => { core._keyDownSeen = true; });
  textarea.addEventListener('keyup', () => { core._keyDownSeen = false; core._keyPressHandled = false; });
  textarea.addEventListener('input', event => nativeInput.call(core, event));
  if (captureKeypress) textarea.addEventListener('keypress', () => emit(' '), true);
  const terminal = { textarea, onData: fn => listeners.push(fn), input: emit };
  if (fix) vm.runInNewContext(binding + '\nbindTerminalKeyboardInput(terminal)', { terminal, setTimeout });
  const event = (type, opts = {}) => textarea.dispatchEvent(type === 'input'
    ? new dom.window.InputEvent(type, { bubbles: true, composed: true, inputType: 'insertText', data: ' ', ...opts })
    : new dom.window.Event(type, { bubbles: true }));
  return { dom, terminal, textarea, output, event, emit, core };
}

test('shipped xterm drops a composed soft-keyboard space after keydown; adapter delivers it once', async () => {
  for (const fixed of [false, true]) {
    const f = fixture(fixed);
    f.event('keydown'); f.event('input'); f.event('keyup');
    await settle(10);
    assert.deepEqual(f.output, fixed ? [' '] : []);
    f.dom.window.close();
  }
});

test('input-only spaces, repeated spaces, and hardware keys are not duplicated', async () => {
  const f = fixture();
  f.event('input'); f.event('input', { data: '  ' });
  f.textarea.addEventListener('keydown', () => f.emit(' '), true);
  f.event('keydown'); f.event('input'); f.event('keyup');
  await settle(10);
  assert.deepEqual(f.output, [' ', '  ', ' ']);
  f.dom.window.close();
});

test('native textarea capture emits beforeinput text only once', () => {
  const f = fixture(true, true);
  f.event('keydown');
  f.event('keypress');
  f.textarea.dispatchEvent(new f.dom.window.InputEvent('beforeinput', {
    bubbles: true, cancelable: true, inputType: 'insertText', data: ' ',
  }));
  f.event('keyup');
  assert.deepEqual(f.output, [' ']);
  f.dom.window.close();
});

test('IME candidate spaces and unrelated edits are left to xterm', async () => {
  const f = fixture();
  f.event('compositionstart'); f.event('keydown');
  f.event('input', { isComposing: true });
  f.event('input'); // composition flag protects engines omitting isComposing
  f.event('compositionend'); f.event('keyup');
  await settle(5);
  f.event('keydown');
  for (const opts of [{ inputType: 'insertCompositionText' }, { inputType: 'insertFromPaste' }]) f.event('input', opts);
  assert.deepEqual(f.output, []);
  f.event('keyup'); f.event('keydown'); f.event('input');
  await settle(10);
  assert.deepEqual(f.output, [' ']);
  f.dom.window.close();
});


test('xterm delayed textarea delivery gets first refusal and cannot duplicate a space', async () => {
  const f = fixture();
  const body = vendor.match(/_handleAnyTextareaChanges\(\)\{(.*?)\}updateCompositionElements/)[1];
  const nativeChanges = vm.runInNewContext('(function(){' + body + '})', { setTimeout });
  const composition = { _textarea: f.textarea, _isComposing: false,
    _coreService: { triggerDataEvent: f.emit } };
  f.textarea.addEventListener('keydown', () => nativeChanges.call(composition));
  f.event('keydown');
  f.textarea.value = ' ';
  f.event('input'); f.event('keyup');
  await settle(10);
  assert.deepEqual(f.output, [' ']);
  f.dom.window.close();
});


test('beforeinput delivers English, digits, symbols, spaces and Unicode immediately exactly once', () => {
  const f = fixture();
  const text = 'aZ019 ~!@#$%^&*()_+-=[]{};:,.?/\\|你好🙂';
  for (const data of text) {
    f.event('keydown');
    const event = new f.dom.window.InputEvent('beforeinput', { inputType: 'insertText', data, bubbles: true, cancelable: true, composed: true });
    f.textarea.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(f.output.at(-1), data);
    f.event('keyup');
  }
  assert.equal(f.output.join(''), text);
  f.dom.window.close();
});

test('input-only keyboards also deliver consecutive text without waiting for the next key', async () => {
  const f = fixture();
  for (const data of ['1','a','@',' ']) {
    f.event('keydown'); f.event('input', {data}); f.event('keyup');
    await settle(5);
    assert.equal(f.output.at(-1), data);
  }
  assert.equal(f.output.join(''), '1a@ ');
  f.dom.window.close();
});

test('composition candidates and control input are never hijacked by beforeinput', () => {
  const f=fixture();
  for(const opts of [{data:' ',isComposing:true}, {data:'字',inputType:'insertCompositionText'}, {data:'\r'}, {data:null,inputType:'deleteContentBackward',isComposing:true}]){
    const e=new f.dom.window.InputEvent('beforeinput',{inputType:'insertText',cancelable:true,bubbles:true,...opts});
    f.textarea.dispatchEvent(e);assert.equal(e.defaultPrevented,false);
  }
  assert.deepEqual(f.output,[]);f.dom.window.close();
});


test('soft keyboard backward and forward delete work even with an empty hidden textarea',()=>{
 const f=fixture();
 for(const inputType of ['deleteContentBackward','deleteContentForward']) {
  const e=new f.dom.window.InputEvent('beforeinput',{inputType,cancelable:true,bubbles:true});
  f.textarea.dispatchEvent(e);assert.equal(e.defaultPrevented,true);
 }
 assert.deepEqual(f.output,['\x7f','\x1b[3~']);f.dom.window.close();
});


test('compositionend followed by committed insertText defers to native IME without duplication',async()=>{
 const f=fixture();
 f.event('compositionstart');f.event('keydown');f.event('compositionend');
 const commit=new f.dom.window.InputEvent('beforeinput',{inputType:'insertText',data:'你',bubbles:true,cancelable:true});
 f.textarea.dispatchEvent(commit);assert.equal(commit.defaultPrevented,false);
 f.event('input',{data:'你'});
 f.emit('你'); // native composition finalizer owns this commit
 await settle(10);
 assert.deepEqual(f.output,['你']);
 const next=new f.dom.window.InputEvent('beforeinput',{inputType:'insertText',data:'1',bubbles:true,cancelable:true});
 f.event('keyup');f.textarea.dispatchEvent(next);
 assert.equal(next.defaultPrevented,true);assert.deepEqual(f.output,['你','1']);
 f.dom.window.close();
});
