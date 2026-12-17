using System.Collections.Concurrent;
using System.IO.Compression;
using System.Text.Json;
using System.Text.RegularExpressions;
using CodeWalker.GameFiles;
using SharpDX;

var gta = Environment.GetEnvironmentVariable("GTAV_DIR") ?? @"C:\Program Files\Rockstar Games\Grand Theft Auto V Legacy";
var outDir = Path.GetFullPath(args.Length > 0 ? args[0] : "data");
Directory.CreateDirectory(Path.Combine(outDir, "cuts"));
GTA5Keys.LoadFromPath(gta, false, null);
var rpf = new RpfManager();
rpf.Init(gta, false, _ => { }, _ => { });
var all = rpf.AllRpfs.Where(r => r.AllEntries != null).SelectMany(r => r.AllEntries).OfType<RpfFileEntry>().ToList();

static int Rank(string path) => path.StartsWith("update\\x64\\dlcpacks") ? 3 : path.StartsWith("update") ? 2 : path.Contains("dlcpacks") ? 1 : 0;

var inv = System.Globalization.CultureInfo.InvariantCulture;
var tolDeg = float.TryParse(Environment.GetEnvironmentVariable("CUT_TOLERANCE"), System.Globalization.NumberStyles.Float, inv, out var td) && td >= 0 ? td : 1f;
var tolPos = tolDeg * 0.005f;
long keyCount = 0, frameCount = 0;
Console.WriteLine($"tolerance {tolDeg} deg, {tolPos * 1000} mm");
float Err(Vector4 x, Vector4 y, bool rot)
{
    if (!rot) return (x - y).Length() / Math.Max(tolPos, 1e-9f);
    var d = Math.Clamp(Math.Abs(Vector4.Dot(x, y)), 0, 1);
    return 2 * MathF.Acos(d) * 180 / MathF.PI / Math.Max(tolDeg, 1e-9f);
}
Vector4 Lerp(Vector4 x, Vector4 y, float t, bool rot)
{
    if (!rot) return x + (y - x) * t;
    var q = Quaternion.Slerp(new Quaternion(x.X, x.Y, x.Z, x.W), new Quaternion(y.X, y.Y, y.Z, y.W), t);
    return new Vector4(q.X, q.Y, q.Z, q.W);
}
List<int> Keys(Vector4[] v, bool rot)
{
    var keys = new List<int> { 0 };
    if (v.Length == 1) return keys;
    if (tolDeg > 0 && v.All(x => Err(x, v[0], rot) <= 0.1f)) return keys;
    int k = 0;
    while (k < v.Length - 1)
    {
        int j = k + 1;
        while (tolDeg > 0 && j + 1 < v.Length && j + 1 - k <= 120)
        {
            int cand = j + 1;
            bool ok = true;
            for (int m = k + 1; m < cand && ok; m++) ok = Err(Lerp(v[k], v[cand], (float)(m - k) / (cand - k), rot), v[m], rot) <= 1f;
            if (!ok) break;
            j = cand;
        }
        keys.Add(j);
        k = j;
    }
    return keys;
}
WritePed();

var faces = Environment.GetEnvironmentVariable("CUT_FACES") == "1";
var ycds = all.Where(f => f.NameLower.EndsWith(".ycd") && f.Path.Contains("cuts"))
    .GroupBy(f => f.NameLower)
    .ToDictionary(g => g.Key, g => g.OrderBy(f => Rank(f.Path)).ThenBy(f => f.Path, StringComparer.OrdinalIgnoreCase).Last());
var cutEntries = all.Where(f => f.NameLower.EndsWith(".cut"))
    .GroupBy(f => f.NameLower)
    .Select(g => g.OrderBy(f => Rank(f.Path)).ThenBy(f => f.Path, StringComparer.OrdinalIgnoreCase).Last())
    .ToList();
Console.WriteLine($"cutscenes {cutEntries.Count}, faces {faces}");

string Str(MetaHash h) => JenkIndex.TryGetString(h.Hash) is { Length: > 0 } s ? s : $"0x{h.Hash:X8}";
bool Rot(byte t) => t == 1 || t == 6 || t == 8;
bool Wide(byte t) => t == 5 || t == 7;
bool Keep(int kind, byte t) => kind switch
{
    0 => t == 7 || t == 8 || t == 27,
    1 => t == 0 || t == 1 || t == 5 || t == 6 || (faces && t >= 24 && t <= 26),
    _ => t == 5 || t == 6,
};

var meta = new ConcurrentBag<object[]>();
long bytes = 0;
int failed = 0, matched = 0, unmatched = 0;
Parallel.ForEach(cutEntries, new ParallelOptions { MaxDegreeOfParallelism = 8 }, ce =>
{
    var name = Path.GetFileNameWithoutExtension(ce.NameLower);
    CutsceneFile2 csf;
    try { csf = rpf.GetFile<CutFile>(ce).CutsceneFile2; } catch { Interlocked.Increment(ref failed); return; }
    if (csf == null) { Interlocked.Increment(ref failed); return; }
    var objs = new List<(int kind, string label, string model, uint anim)>();
    var refCounts = new Dictionary<uint, int>();
    foreach (var o in (csf.pCutsceneObjects ?? []).OfType<CutObject>().OrderBy(o => o.iObjectId))
    {
        int kind; MetaHash model;
        switch (o)
        {
            case CutCameraObject c: kind = 0; model = c.cName; break;
            case CutPedModelObject p: kind = 1; model = p.StreamingName; break;
            case CutPropModelObject p: kind = 2; model = p.StreamingName; break;
            case CutVehicleModelObject v: kind = 3; model = v.StreamingName; break;
            case CutWeaponModelObject wp: kind = 4; model = wp.StreamingName; break;
            default: continue;
        }
        var label = Str(((CutNamedObject)o).cName);
        uint anim = model.Hash;
        if (kind > 0 && anim != 0)
        {
            var n = refCounts.GetValueOrDefault(anim);
            if (n > 0) anim = JenkHash.GenHash($"{Str(model)}^{n}");
            refCounts[model.Hash] = n + 1;
        }
        objs.Add((kind, label, Str(model), anim));
    }
    var cutsList = csf.cameraCutList ?? [];
    int sectionCount = cutsList.Length + 1;
    var ms = new MemoryStream();
    var w = new BinaryWriter(ms);
    w.Write((byte)1);
    w.Write((ushort)objs.Count);
    var sectionStart = ms.Position;
    w.Write((ushort)0);
    int sections = 0;
    var animated = new bool[objs.Count];
    for (int si = 0; si < sectionCount; si++)
    {
        if (!ycds.TryGetValue($"{name}-{si}.ycd", out var ye)) continue;
        YcdFile y;
        try { y = rpf.GetFile<YcdFile>(ye); } catch { continue; }
        var map = new Dictionary<uint, ClipBase>();
        foreach (var cme in y.ClipMapEntries ?? [])
        {
            var sn = cme?.Clip?.ShortName ?? "";
            if (sn.EndsWith($"-{si}")) sn = sn[..^($"-{si}".Length)];
            if (sn.EndsWith("_dual")) sn = sn[..^5];
            JenkIndex.Ensure(sn);
            map[JenkHash.GenHash(sn)] = cme.Clip;
        }
        float start = si == 0 ? 0 : cutsList[si - 1];
        float end = si < cutsList.Length ? cutsList[si] : csf.fTotalDuration;
        var anims = new List<Animation>();
        var animIndex = new Dictionary<Animation, int>();
        int Index(Animation a)
        {
            if (a?.Sequences?.data_items == null || a.Frames == 0) return -1;
            if (!animIndex.TryGetValue(a, out var i)) { i = anims.Count; anims.Add(a); animIndex[a] = i; }
            return i;
        }
        var parts = new List<(int anim, float s, float e, float r)>[objs.Count];
        var animKind = new Dictionary<int, int>();
        for (int oi = 0; oi < objs.Count; oi++)
        {
            parts[oi] = [];
            var key = objs[oi].kind == 0 ? JenkHash.GenHash(objs[oi].label.ToLowerInvariant()) : objs[oi].anim;
            if (!map.TryGetValue(key, out var clip) && objs[oi].kind == 0) clip = map.Values.FirstOrDefault(c => (c.ShortName ?? "").Contains("camera", StringComparison.OrdinalIgnoreCase));
            if (clip is ClipAnimation ca) { var i = Index(ca.Animation); if (i >= 0) { parts[oi].Add((i, ca.StartTime, ca.EndTime, ca.Rate)); animKind[i] = objs[oi].kind; } }
            else if (clip is ClipAnimationList cl) foreach (var p in cl.Animations?.Data ?? []) { var i = Index(p.Animation); if (i >= 0) { parts[oi].Add((i, p.StartTime, p.EndTime, p.Rate)); animKind[i] = objs[oi].kind; } }
            if (parts[oi].Count > 0) animated[oi] = true;
        }
        sections++;
        w.Write(start); w.Write(end);
        w.Write((ushort)anims.Count);
        foreach (var pl in parts)
        {
            w.Write((ushort)pl.Count);
            foreach (var p in pl) { w.Write((ushort)p.anim); w.Write(p.s); w.Write(p.e); w.Write(p.r == 0 ? 1f : p.r); }
        }
        for (int ai = 0; ai < anims.Count; ai++)
        {
            var a = anims[ai];
            var kind = animKind[ai];
            var ids = a.BoneIds?.data_items ?? [];
            var tracks = new List<(ushort tag, byte type, Vector4[] values)>();
            for (int b = 0; b < ids.Length; b++)
            {
                var t = ids[b].Track;
                if (!Keep(kind, t)) continue;
                var full = new Vector4[a.Frames];
                try
                {
                    for (int f = 0; f < a.Frames; f++)
                    {
                        var s = a.Sequences.data_items[f / a.SequenceFrameLimit].Sequences[b];
                        var fi = f % a.SequenceFrameLimit;
                        if (Rot(t)) { var q = s.EvaluateQuaternion(fi); q.Normalize(); full[f] = new Vector4(q.X, q.Y, q.Z, q.W); }
                        else full[f] = s.EvaluateVector(fi);
                    }
                }
                catch { continue; }
                if (Rot(t)) for (int f = 1; f < full.Length; f++) if (Vector4.Dot(full[f], full[f - 1]) < 0) full[f] = -full[f];
                tracks.Add((ids[b].BoneId, t, full));
            }
            w.Write(a.Frames);
            w.Write(a.Duration);
            w.Write((ushort)tracks.Count);
            foreach (var (tag, type, full) in tracks)
            {
                var keys = Keys(full, Rot(type));
                Interlocked.Add(ref keyCount, keys.Count);
                Interlocked.Add(ref frameCount, full.Length);
                w.Write(tag);
                w.Write(type);
                w.Write((ushort)keys.Count);
                foreach (var k in keys) w.Write((ushort)k);
                foreach (var k in keys)
                {
                    var v = full[k];
                    if (Rot(type))
                    {
                        var q = v.W < 0 ? -v : v;
                        w.Write((short)Math.Round(q.X * 32767)); w.Write((short)Math.Round(q.Y * 32767)); w.Write((short)Math.Round(q.Z * 32767));
                    }
                    else if (Wide(type)) { w.Write(v.X); w.Write(v.Y); w.Write(v.Z); }
                    else { w.Write((System.Half)v.X); w.Write((System.Half)v.Y); w.Write((System.Half)v.Z); }
                }
            }
        }
    }
    if (sections == 0) { Interlocked.Increment(ref failed); return; }
    ms.Position = sectionStart;
    w.Write((ushort)sections);
    var raw = ms.ToArray();
    var gz = new MemoryStream();
    using (var z = new GZipStream(gz, CompressionLevel.SmallestSize, true)) z.Write(raw);
    File.WriteAllBytes(Path.Combine(outDir, "cuts", name + ".bin"), gz.ToArray());
    Interlocked.Add(ref bytes, gz.Length);
    for (int oi = 0; oi < objs.Count; oi++) if (objs[oi].kind > 0) { if (animated[oi]) Interlocked.Increment(ref matched); else Interlocked.Increment(ref unmatched); }
    var off = csf.vOffset;
    meta.Add([name, MathF.Round(csf.fTotalDuration, 2), new[] { MathF.Round(off.X, 1), MathF.Round(off.Y, 1), MathF.Round(off.Z, 1) }, MathF.Round(csf.fRotation, 4),
        objs.Select((o, i) => new object[] { o.kind, o.label, o.model, animated[i] ? 1 : 0 }).ToList()]);
});

File.WriteAllText(Path.Combine(outDir, "cutscenes.json"), JsonSerializer.Serialize(new { cutscenes = meta.OrderBy(m => (string)m[0], StringComparer.Ordinal).ToList() }));
Console.WriteLine($"written {meta.Count}, failed {failed}, {bytes / 1048576} MB, objects animated {matched}, not animated {unmatched}");
Console.WriteLine($"keys {keyCount} of {frameCount} frames ({100.0 * keyCount / Math.Max(frameCount, 1):f1}%)");
void WritePed()
{
    var yftEntry = all.First(f => f.NameLower == "mp_m_freemode_01.yft" && !f.Path.Contains("dlc"));
    var skel = rpf.GetFile<YftFile>(yftEntry).Fragment.Drawable.Skeleton;
    var bones = skel.Bones.Items;
    var ms = new MemoryStream();
    var w = new BinaryWriter(ms);
    w.Write((ushort)bones.Length);
    foreach (var b in bones)
    {
        w.Write(b.Tag); w.Write((short)b.ParentIndex);
        w.Write(b.Translation.X); w.Write(b.Translation.Y); w.Write(b.Translation.Z);
        w.Write(b.Rotation.X); w.Write(b.Rotation.Y); w.Write(b.Rotation.Z); w.Write(b.Rotation.W);
        w.Write(b.Scale.X); w.Write(b.Scale.Y); w.Write(b.Scale.Z);
    }
    var parts = new Regex(@"^(head|uppr|lowr|feet|hand|jbib)_000_\w\.ydd$");
    var comps = all.Where(f => f.Path.Contains("streamedpeds_mp.rpf\\mp_m_freemode_01\\") && !f.Path.Contains("dlc") && parts.IsMatch(f.NameLower)).ToList();
    var geoms = new List<DrawableGeometry>();
    foreach (var c in comps)
    {
        var d = rpf.GetFile<YddFile>(c);
        foreach (var dr in d.Drawables ?? [])
            foreach (var m in dr.DrawableModels?.High ?? [])
                foreach (var g in m.Geometries ?? []) if (g.VertexData?.VertexBytes != null && g.IndexBuffer?.Indices != null) geoms.Add(g);
    }
    w.Write((ushort)geoms.Count);
    foreach (var g in geoms)
    {
        var vd = g.VertexData;
        var info = vd.Info;
        int n = vd.VertexCount, stride = vd.VertexStride;
        var b = vd.VertexBytes;
        int oP = info.GetComponentOffset(0), oW = info.GetComponentOffset(1), oI = info.GetComponentOffset(2), oN = info.GetComponentOffset(3);
        var idx = g.IndexBuffer.Indices;
        w.Write(n); w.Write(idx.Length - idx.Length % 3);
        for (int i = 0; i < n; i++)
        {
            int o = i * stride;
            w.Write(BitConverter.ToSingle(b, o + oP)); w.Write(BitConverter.ToSingle(b, o + oP + 4)); w.Write(BitConverter.ToSingle(b, o + oP + 8));
            var nx = BitConverter.ToSingle(b, o + oN); var ny = BitConverter.ToSingle(b, o + oN + 4); var nz = BitConverter.ToSingle(b, o + oN + 8);
            w.Write((sbyte)Math.Round(nx * 127)); w.Write((sbyte)Math.Round(ny * 127)); w.Write((sbyte)Math.Round(nz * 127)); w.Write((byte)0);
            for (int k = 0; k < 4; k++)
            {
                var bi = b[o + oI + k];
                w.Write((byte)(g.BoneIds != null && bi < g.BoneIds.Length ? g.BoneIds[bi] : bi));
            }
            for (int k = 0; k < 4; k++) w.Write(b[o + oW + k]);
        }
        for (int i = 0; i < idx.Length - idx.Length % 3; i++) w.Write(idx[i]);
    }
    File.WriteAllBytes(Path.Combine(outDir, "ped.bin"), ms.ToArray());
    Console.WriteLine($"ped: {bones.Length} bones, {comps.Count} components, {geoms.Count} geometries, {ms.Length / 1024} KB; vertex types {string.Join(",", geoms.Select(g => g.VertexData.Info.GetComponentType(0) + "/" + g.VertexData.Info.GetComponentType(1) + "/" + g.VertexData.Info.GetComponentType(2) + "/" + g.VertexData.Info.GetComponentType(3)).Distinct())}");
}
