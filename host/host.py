#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
正方 URP 教务系统验证码识别宿主（Native Messaging / HTTP 双模式）

模式一（默认，Edge 扩展自动拉起）：
    Edge 通过 Native Messaging 建立 stdin/stdout 管道，本进程按需启动、
    连接断开即退出。协议为 [4 字节小端长度][UTF-8 JSON]。

模式二（可选）：
    python host.py --http 8765
    监听 127.0.0.1:8765，扩展设置里选“HTTP 模式”即可调用。

请求：
    {"id":1,"cmd":"ping"}
    {"id":2,"cmd":"ocr","image":"<base64 of jpg/png>","vote":true}
响应：
    {"id":2,"ok":true,"text":"8bm4","votes":9,"conf":1.0,"ms":63}

注意：Native Messaging 的 stdout 必须是纯协议流，任何 print/日志都会
破坏协议，因此启动时把 sys.stdout 重定向到 stderr，只用原始 buffer 写回。
"""

import base64
import io
import json
import os
import struct
import sys
import time

# ---- 保护 stdout：所有日志/第三方库输出改走 stderr ----
_PROTO_OUT = sys.stdout.buffer
sys.stdout = sys.stderr

import logging
logging.getLogger().setLevel(logging.ERROR)

_ocr = None


def get_ocr():
    global _ocr
    if _ocr is None:
        import ddddocr  # 延迟导入，让 ping 更快
        _ocr = ddddocr.DdddOcr(show_ad=False)
    return _ocr


LEGAL = set('abcdefghijklmnopqrstuvwxyz0123456789')


def _recognize_once(img_bytes):
    try:
        return (get_ocr().classification(img_bytes) or '').strip()
    except Exception:
        return ''


def recognize(img_bytes, vote=True):
    """
    识别 + 投票。

    做法：
      - 原图识别结果作为“锚点”（ddddocr 对原图最准）
      - 再用 8 个轻微变换（±4°、0.92/1.0/1.08）交叉验证；变体先加白边，
        避免边缘噪点被识别成多余字符
      - 变体结果若是 5/6 个字符，规整成 4 字符再与锚点比（去掉首/尾字符）
      - 票数 = 与锚点一致的变体数 + 1（锚点自己算一票），满分 9
    返回 (text, votes, conf, details)
    """
    from PIL import Image, ImageOps

    im = Image.open(io.BytesIO(img_bytes)).convert('RGB')
    base = _recognize_once(img_bytes).strip()
    details = [{'a': 0, 's': 1.0, 't': base, 'anchor': True}]
    if not vote:
        return base, (1 if len(base) == 4 else 0), (1.0 if len(base) == 4 else 0.0), details

    votes = {base: 1}
    total = 1
    for ang in (-4, 0, 4):
        for sc in (0.92, 1.0, 1.08):
            if ang == 0 and sc == 1.0:
                continue            # 原图已在锚点里
            v = im
            if sc != 1.0:
                v = v.resize((max(1, int(im.width * sc)), max(1, int(im.height * sc))),
                             Image.LANCZOS)
            if ang:
                v = v.rotate(ang, resample=Image.BICUBIC, fillcolor=(230, 230, 230))
            buf = io.BytesIO()
            v.save(buf, format='PNG')
            s = _recognize_once(buf.getvalue()).strip()
            details.append({'a': ang, 's': sc, 't': s})
            total += 1
            cand = _align4(s, base)
            if cand is None:
                continue
            votes[cand] = votes.get(cand, 0) + 1

    best, n = max(votes.items(), key=lambda kv: kv[1])
    return best, n, (n / total if total else 0.0), details


def _align4(s, base):
    """把变体结果规整成 4 字符候选，便于和锚点比较；无法规整返回 None。"""
    if not s:
        return None
    s = s.strip()
    if len(s) == 4 and all(c in LEGAL for c in s):
        return s
    if len(s) > 4:
        # 去掉首字符 / 尾字符后取 4 个；哪一个与锚点相同就用哪个，否则取尾部 4 个
        head, tail = s[1:5], s[-4:]
        if head == base:
            return head
        if tail == base:
            return tail
        if len(head) == 4 and all(c in LEGAL for c in head):
            return tail if all(c in LEGAL for c in tail) else head
    return None


def handle(msg):
    cmd = (msg.get('cmd') or '').lower()
    rid = msg.get('id')
    if cmd == 'ping':
        return {'id': rid, 'ok': True, 'ready': True, 'engine': 'ddddocr'}
    if cmd == 'bye':
        return {'id': rid, 'ok': True, 'bye': True}
    if cmd == 'ocr':
        raw = msg.get('image') or ''
        if raw.startswith('data:'):
            raw = raw.split(',', 1)[-1]
        try:
            data = base64.b64decode(raw)
        except Exception as e:
            return {'id': rid, 'ok': False, 'error': 'bad base64: %s' % e}
        t0 = time.time()
        text, votes, conf, details = recognize(data, vote=msg.get('vote', True))
        return {'id': rid, 'ok': True, 'text': text, 'votes': votes,
                'conf': round(float(conf), 3), 'ms': int((time.time() - t0) * 1000),
                'details': details if msg.get('debug') else []}
    return {'id': rid, 'ok': False, 'error': 'unknown cmd'}


# ---------------- Native Messaging 模式 ----------------

def read_msg(stream):
    head = stream.read(4)
    if len(head) < 4:
        return None
    n = struct.unpack('<I', head)[0]
    if n == 0 or n > 64 * 1024 * 1024:
        return None
    body = stream.read(n)
    if len(body) < n:
        return None
    try:
        return json.loads(body.decode('utf-8'))
    except Exception:
        return None


def write_msg(obj):
    b = json.dumps(obj, ensure_ascii=False).encode('utf-8')
    _PROTO_OUT.write(struct.pack('<I', len(b)))
    _PROTO_OUT.write(b)
    _PROTO_OUT.flush()


def native_main():
    stdin = sys.stdin.buffer
    # 预热：先加载模型，避免首个请求等待
    try:
        get_ocr()
    except Exception as e:
        write_msg({'ok': False, 'error': 'ddddocr unavailable: %s' % e})
    while True:
        msg = read_msg(stdin)
        if msg is None:
            break
        resp = handle(msg)
        write_msg(resp)
        if resp.get('bye'):
            break


# ---------------- HTTP 模式（可选） ----------------

def http_main(port):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class H(BaseHTTPRequestHandler):
        def _send(self, code, obj):
            b = json.dumps(obj, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            if self.path == '/ping':
                self._send(200, {'ok': True, 'ready': True, 'engine': 'ddddocr'})
            elif self.path == '/bye':
                self._send(200, {'ok': True})
                raise SystemExit(0)
            else:
                self._send(404, {'ok': False})

        def do_POST(self):
            n = int(self.headers.get('Content-Length') or 0)
            try:
                msg = json.loads(self.rfile.read(n).decode('utf-8'))
            except Exception as e:
                self._send(400, {'ok': False, 'error': str(e)})
                return
            self._send(200, handle(msg))

        def log_message(self, *a):
            pass

    get_ocr()
    print('listening 127.0.0.1:%d' % port, file=sys.stderr)
    ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()


if __name__ == '__main__':
    if '--http' in sys.argv:
        i = sys.argv.index('--http')
        p = int(sys.argv[i + 1]) if len(sys.argv) > i + 1 else 8765
        http_main(p)
    else:
        native_main()
