// Build a Vela copy from the user's working script: add only the zone support
// and refresh the data block. Everything else stays byte-identical.
import fs from 'node:fs';

const SRC = '/Users/shivam94/.t3/userdata/attachments/e9d1966f-3fcc-47ab-8e97-ecd02ce30538-39cd7267-0db5-4b68-a2d4-87196b0e25cd-txt.txt';
const OUT = '/Users/shivam94/Downloads/varis-bands/varis_bands_vela.pine';
const BLOCK = fs.readFileSync('/Users/shivam94/varis-ri/ri-data.txt', 'utf8').trim();

let s = fs.readFileSync(SRC, 'utf8');
const before = s;

// 1. state
const varsOld = 'var string dChosen   = ""\n';
const varsNew = varsOld +
`var float dEtfOpen   = na
var string dZoneList = ""
// Zone bounds arrive as raw ETF prices plus the ETF 09:30 open, so the chart
// scales them with its own open — the same ratio the RS browser extension uses.
var array<string> zKind = array.new<string>()
var array<float>  zLo   = array.new<float>()
var array<float>  zHi   = array.new<float>()
var bool zScaled = false
`;
if (!s.includes(varsOld)) throw new Error('vars anchor missing');
s = s.replace(varsOld, varsNew);

// 2. parse
const parseOld = '                    dChosen := array.size(f) > 12 ? array.get(f, 12) : ""\n';
const parseNew = parseOld +
`                    dEtfOpen := fNum(f, 16)
                    dZoneList := array.size(f) > 17 ? array.get(f, 17) : ""
                    array.clear(zKind)
                    array.clear(zLo)
                    array.clear(zHi)
                    if str.length(dZoneList) > 0
                        zScaled := not na(dEtfOpen) and dEtfOpen > 0
                        array<string> zItems = str.split(dZoneList, "|")
                        for zi = 0 to array.size(zItems) - 1
                            string zIt = array.get(zItems, zi)
                            int zColon = str.pos(zIt, ":")
                            if zColon > 0
                                string zRange = str.substring(zIt, zColon + 1, str.length(zIt))
                                int zDash = str.pos(zRange, "-")
                                if zDash > 0
                                    float zl = str.tonumber(str.substring(zRange, 0, zDash))
                                    float zh = str.tonumber(str.substring(zRange, zDash + 1, str.length(zRange)))
                                    if not na(zl) and not na(zh) and zh > zl and zl > 0
                                        array.push(zKind, str.substring(zIt, 0, zColon))
                                        array.push(zLo, zl)
                                        array.push(zHi, zh)
                    else
                        zScaled := false
                        if not na(dBLo) and not na(dBHi) and dBHi > dBLo and dBLo > 0
                            array.push(zKind, "BULL")
                            array.push(zLo, dBLo)
                            array.push(zHi, dBHi)
                        if not na(dBeLo) and not na(dBeHi) and dBeHi > dBeLo and dBeLo > 0
                            array.push(zKind, "BEAR")
                            array.push(zLo, dBeLo)
                            array.push(zHi, dBeHi)
`;
if (!s.includes(parseOld)) throw new Error('parse anchor missing');
s = s.replace(parseOld, parseNew);

// 3. factor
const hasOld = 'hasBull = not na(dBLo) and not na(dBHi) and dBHi > dBLo and dBLo > 0\nhasBear = not na(dBeLo) and not na(dBeHi) and dBeHi > dBeLo and dBeLo > 0\n';
const hasNew =
`bool zReady = not zScaled or (not na(dEtfOpen) and dEtfOpen > 0 and not na(rthOpen) and rthOpen > 0)
zK = 1.0
if zScaled and not na(dEtfOpen) and dEtfOpen > 0 and not na(rthOpen) and rthOpen > 0
    zK := rthOpen / dEtfOpen
`;
if (!s.includes(hasOld)) throw new Error('factor anchor missing');
s = s.replace(hasOld, hasNew);

// 4. boxes
const startMarker = '// ── Shaded zones (boxes, session-scoped) ────────────────────────────────────\n';
const endMarker = 'if eGap and inDay and isRTH';
const i = s.indexOf(startMarker);
const j = s.indexOf(endMarker);
if (i < 0 || j < 0 || j < i) throw new Error('box anchors missing');
const boxes =
`var box bGap = na
var array<box> bZone = array.new<box>()

if newDay
    if array.size(bZone) > 0
        for bi = 0 to array.size(bZone) - 1
            box.delete(array.get(bZone, bi))
        array.clear(bZone)
    if not na(bGap)
        box.delete(bGap)
        bGap := na

if eZones and inDay and zReady and array.size(zKind) > 0
    for bi = 0 to array.size(zKind) - 1
        float zl = array.get(zLo, bi) * zK
        float zh = array.get(zHi, bi) * zK
        color zc = array.get(zKind, bi) == "BEAR" ? colBear : colBull
        if array.size(bZone) <= bi
            array.push(bZone, box.new(dayStart, zh, time + extMs, zl, xloc = xloc.bar_time, border_color = color.new(zc, 55), border_width = 1, bgcolor = color.new(zc, 92)))
        else
            box b = array.get(bZone, bi)
            box.set_right(b, time + extMs)
            box.set_top(b, zh)
            box.set_bottom(b, zl)

`;
s = s.slice(0, i) + startMarker + boxes + s.slice(j);

// 5. data block
if (!/^RI_DATA = ".*"$/m.test(s)) throw new Error('RI_DATA anchor missing');
s = s.replace(/^RI_DATA = ".*"$/m, `RI_DATA = "${BLOCK}"`);

// 6. docs
s = s.replace(
  '//    ROOT=ri/ddU/ddL/dynHP/dynMHP/hp/mhp/bullLo/bullHi/bearLo/bearHi[/Z26:3881.7|...] , ...',
  '//    ROOT=.../bearLo/bearHi[/month:close|...][/month][/etfHp/etfMhp/etfPrev/etfOpen/zoneList]\n//    zoneList is "BULL:642-720|BEAR:544.8-635" in raw ETF prices.'
);

fs.writeFileSync(OUT, s);
console.log('wrote', OUT, s.length, 'bytes,', s.split('\n').length, 'lines');
console.log('changed', before !== s);
