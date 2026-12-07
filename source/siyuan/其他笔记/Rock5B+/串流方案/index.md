---
title: '串流方案'
date: '2026-08-24T17:28:41+08:00'
updated: '2026-11-20T10:24:23+08:00'
layout: page
type: siyuan-note
notebook: '学习笔记'
permalink: 'siyuan/其他笔记/Rock5B+/串流方案/'
siyuan_source: '其他笔记/Rock5B+/串流方案.md'
comments: false
categories:
  - '学习笔记'
  - '其他笔记'
  - 'Rock5B+'
---

# <span id="" style="display: none;"></span>串流方案

‍

> **标题**：串流方案  
> **类型**：笔记  
> **状态**：已完成  
> **标签**：​#文档/笔记#​  
> **创建**：2026-08-24  
> **更新**：2026-08-24  
> **来源**：原创

# Rock5B+ 串流方案（Sunshine → Moonlight，IPv6 直连）

> 本文记录 2026-11 实际在跑的这一套：Windows 主机跑 Sunshine，Rock 5B+ 跑自编译 Moonlight，**经公网 IPv6 直连**，音频走 2K USB Camera，由看门狗兜住卡死。  
> 目标是「换一台机器也能照着复刻」，所以写的是**参数、脚本、判断依据和踩过的坑**，不只是结论。

## 一、方案总览

### 1.1 一句话

**Sunshine 编码 → 公网 IPv6 → Rock5B+ 上的 Moonlight（RKMPP 硬解）→ MIPI 屏 + USB 声卡。**

### 1.2 拓扑

```mermaid
flowchart LR
    D["Cloudflare AAAA<br/>stream.yanghanlin.cn"]
    subgraph W["Windows 主机 · RTX 4050"]
        S["Sunshine v2026.1023<br/>h264_nvenc · VDD 1080p"]
    end
    subgraph R["Rock 5B+ · RK3588"]
        M["Moonlight 6.2.0<br/>h264_rkmpp 硬解"]
    end
    D -.->|"每 5 分钟核对"| S
    S <-->|"公网 IPv6 · 1080p60 / 30 Mbps"| M
    M --> P["DSI-1 1280×800"]
    M --> A["2K USB Camera 出声"]
```

### 1.3 三条链路各管什么

|链路|走什么|用途|为什么不混用|
| ------| ----------------------| ------------------| --------------------------------|
|串流|公网 IPv6 直连，​`stream.yanghanlin.cn:47984/47989`|视频/音频/输入|要带宽和低延迟，走不了中继|
|管理|ZeroTier ​`████`|SSH、文件、面板|稳定、穿透 NAT，但不适合大流量|
|内网|`████`|同屋时的直连备份|现在两端不在同一张网|

### 1.4 软硬件清单

|角色|项目|版本 / 值|
| ------| ------------| --------------------------------------------------------|
|主机|显卡|NVIDIA GeForce RTX 4050 Laptop GPU|
|主机|Sunshine|`v2026.1023.3745`​，装在 ​`D:\Sunshine`|
|主机|编码器|`h264_nvenc`（P4 / async / cbr / two-pass / rfi / spatial-aq）|
|主机|虚拟显示器|VDD，1 台，​`1920x1080`|
|主机|公网地址|`stream.yanghanlin.cn`（AAAA，动态）|
|Rock|系统|Debian 12 + Rockchip 内核|
|Rock|Moonlight|`6.2.0`​，源码 ​`/home/radxa/moonlight-qt`​，二进制 ​`app/moonlight`|
|Rock|ffmpeg|自编译 ​`ffmpeg-rockchip`​（​`d90e3a1c18`​），含 ​`--enable-rkmpp --enable-rkrga`|
|Rock|解码器|`h264_rkmpp`​（​`h264_v4l2m2m` 会失败）|
|Rock|显示|`DSI-1` 1280x800@60（8 寸 MIPI 屏）|
|Rock|音频|2K USB Camera 的 ​`mono-fallback` 配置档|

### 1.5 现在的运行参数

- 分辨率 ​`1920x1080`​，帧率 ​`60`​，码率 ​`30000` kbps（30 Mbps）
- 显示模式 ​`borderless`​，​`--no-vsync`​，​`--capture-system-keys always`
- 看门狗：15 秒采样、流量阈值 60 KB、CPU 阈值 20 tick、连续 4 次才重启

## 二、为什么是这套方案

### 2.1 为什么用 Sunshine + Moonlight

Moonlight 是 NVIDIA GameStream 协议的客户端，Sunshine 是它的开源服务端。选它的理由：延迟可做到 20 ms 级、支持硬编硬解、协议成熟、Rock 端能利用 RK3588 的 MPEG-TS/VPU 硬解。

> 更早的实测记录在本机 ​`~/bin/moonlight-stream.sh.bak-extreme` 等备份里：从 1080p120/70 Mbps 一路降下来的过程见第八节。

### 2.2 为什么不用 ZeroTier 串流

ZeroTier 能连上，但**串流不该走它**，原因有三层，按发现顺序写：

1. **会偷偷走 ZeroTier。**  第一次实测（2026-11-03，593 秒）时看日志才发现 socket 绑在 ​`192.168.195.5`：

   ```
   Processing new PC "TangSong.local." from mDNS with local address "████:47989"
   "TangSong" is now at "████:47989"
   ```

   Moonlight 用 mDNS 发现了主机，自动改走 ZeroTier 地址——配置里写的 ​`stream.yanghanlin.cn` 被覆盖了。
2. **中继降级不可控。**  公网 IPv6 抖动时，ZeroTier 会退到中继（relay），延迟从 4 ms 涨到 200 ms 以上，而串流对延迟极其敏感。这一点是使用者的明确顾虑，也是这套方案最终放弃 ZT 的直接原因。
3. **带宽是共享的。**  ZeroTier 走的是它的骨干网，30 Mbps 持续流会把整条虚拟网络占用掉，连带着 SSH 管理通道也一起卡。

> 结论：ZeroTier 只留作**管理通道**（SSH/文件），串流强制走 IPv6。

### 2.3 为什么是 1080p60 / 30 Mbps

**不是猜的，是撞出来的。**  2026-11-02 之前跑的是 ​`1080p120 / 70 Mbps`，症状是：

- `~/.cache/moonlight-live.log`​ 里 ​`Waiting for IDR frame`​ 累计 **1900 次**
- `Unrecoverable frame 13680: 10+3=13 received < 33 needed`——一帧 33 个包只收到 13 个
- `Control message took over 10 ms to send (net latency: 323 / 409 / 631 / 670 ms)`——单程延迟从个位数毫秒涨到几百毫秒
- `~/.cache/moonlight-events.jsonl`​ 里 ​`watchdog_restart`​ 累计 **52 次**，二十分钟内能被强杀三次

同期本地侧完全正常：有线 ​`enP4p65s0`​ 1000 Mbps full duplex、MTU 1500、到网关 0.37 ms 丢包 0%、Rock 温度 46 °C、Moonlight 进程 CPU 30%。**瓶颈就在这条公网路径的上行带宽**，70 Mbps 超过它的稳定承载，拥塞导致突发丢包，丢包导致等关键帧，等关键帧导致画面冻结，冻结又被看门狗判成断流——一条完整的误判链。

降到 30 Mbps 后：会话 75 秒 / 46 秒均 **0 丢帧**（​`{"resolution":"1920x1080x60","bitrateKbps":30000,"droppedFrames":0}`）。

> 经验值：码率不要超过主机上行带宽的 60%。家宽上行普遍 30–50 Mbps，所以 30 Mbps 是个安全上限。

### 2.4 为什么关 mDNS、清空回退地址

Moonlight 的主机记录里有四个地址槽：​`ipv6address`​、​`localaddress`​、​`manualaddress`​、​`remoteaddress`​。只要 ​`localaddress`​ 或 ​`remoteaddress`​ 有值，连不上时就会**静默回退**，于是你以为在走 IPv6，其实走了别的路。

现在的配置是**只留** ​**​`manualaddress=stream.yanghanlin.cn`​**​，其余三个清空，并在 ​`[General]`​ 里 ​`mdns=false`​。副作用要接受：IPv6 不通时直接报错，不会偷偷换路——**宁可报错，也不要假连通**。

## 三、主机侧：Windows + Sunshine

### 3.1 安装

- 装在 ​`D:\Sunshine`​，以服务方式运行：服务名 ​`SunshineService`​，可执行文件 ​`D:\Sunshine\tools\sunshinesvc.exe`
- 版本 ​`v2026.1023.3745`（中文改版，日志里有「非常驻模式，销毁VDD」「正在恢复显示设备设置」等中文字样）
- Web 管理界面：​`https://localhost:47990`（首次要设用户名密码）

### 3.2 ​`D:\Sunshine\config\sunshine.conf`

```ini
adapter_name = NVIDIA GeForce RTX 4050 Laptop GPU
address_family = both
av1_mode = 1
hevc_mode = 1
fec_auto = enabled
keep_sink_default = true
locale = zh
output_name = ZakoHDR
display_device_prep = ensure_only_display
stop_on_last_video_session = true
resolutions = [1280x720,1920x1080,2560x1080,2560x1440,2560x1600,3440x1440,3840x2160]
fps = [120]
minimum_fps_target = 120
clients = [{"name":"Rock5B+","uuid":"86ACA44E-E785-4AED-A430-68CB3E349BEF"}]
```

逐项说明：

|键|作用|备注|
| -------------| -------------------------------| ---------------------------------------------|
|`adapter_name`|指定用哪块 GPU 编码|双显卡机器必须写死|
|`address_family`|监听 IPv4/IPv6|`both` 才可能走 IPv6|
|`av1_mode`​ / ​`hevc_mode`|AV1/HEVC 支持|`1` = 启用但不优先，实际协商结果还是 H.264|
|`fec_auto`|前向纠错|丢包环境建议开|
|`keep_sink_default`|会话结束恢复默认音频设备|否则本机声音会被改走|
|`output_name`|输出到哪块显示器|与 VDD 配合|
|`display_device_prep`|`ensure_only_display` = 会话期间只留目标显示器|防止多屏错位|
|`stop_on_last_video_session`|最后一个会话结束就停|省电|
|`resolutions`​ / ​`fps`|允许客户端选的档位|与 VDD 的 EDID 要对齐|
|`minimum_fps_target`|最小目标帧率|**这里是 120，与客户端 60 fps 不匹配**，见 3.6|

### 3.3 虚拟显示器（VDD）

`D:\Sunshine\config\vdd_settings.xml`：

```xml
<monitors><count>1</count></monitors>
<gpu><friendlyname>NVIDIA GeForce RTX 4050 Laptop GPU</friendlyname></gpu>
<global>
  <g_refresh_rate>60</g_refresh_rate>
  <g_refresh_rate>90</g_refresh_rate>
  <g_refresh_rate>120</g_refresh_rate>
  <g_refresh_rate>144</g_refresh_rate>
</global>
<resolutions>… 1280x720 / 1920x1080 / 2560x1080 / 2560x1440 / 2560x1600 / 3440x1440 / 3840x2160 …</resolutions>
<colour><SDR10bit>false</SDR10bit><HDRPlus>false</HDRPlus><ColourFormat>RGB</ColourFormat></colour>
<cursor><HardwareCursor>true</HardwareCursor></cursor>
<edid><CustomEdid>false</CustomEdid><EdidProfile>auto</EdidProfile><Vrr>false</Vrr></edid>
```

作用：**主机没接物理显示器（或盖着盖子）时，也要有一块 1920x1080 的显示器给 Sunshine 采集**。会话开始时 Sunshine 创建 VDD，结束时销毁并恢复原显示拓扑——日志里的「非常驻模式，销毁VDD」「正在恢复显示设备设置」就是这两步。

### 3.4 应用列表 ​`D:\Sunshine\config\apps.json`

只配了一个应用 ​`Desktop`：

- `auto-detach: true`​、​`wait-all: true`​、​`exit-timeout: 5`
- 菜单项：「触摸键盘」​`.\tools\qiin-tabtip.exe`​、「桌宠」​`.\assets\gui\sunshine-gui.exe --toolbar`

### 3.5 端口与防火墙

监听（​`Get-NetTCPConnection`）：

|端口|协议|用途|
| -------| ------| --------------|
|47984|TCP|HTTPS 控制|
|47989|TCP|HTTP 控制|
|47990|TCP|Web 管理界面|
|48010|TCP|RTSP|
|48020|TCP|控制备用|

视频/音频走 UDP，Sunshine 用**临时端口**回传，所以不体现在固定监听里。Windows 防火墙已有四条入站放行：​`Sunshine`​ ×2、​`Sunshine NatPierce`​、​`Sunshine NatPierce UDP`，全部 Inbound Allow / Enabled。

### 3.6 编码器日志怎么读

`D:\Sunshine\config\sunshine.log` 最近一次会话的关键行：

```
Audio capture format is [F32 48000 2.0]
Opus initialized: 48 kHz, 2 channels, 512 kbps (total), LOWDELAY
Fractional framerate: 60/1 (60 fps)
HDR: DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709, Bits: 8
Creating encoder [h264_nvenc]
NvEnc: created encoder v1301 H.264 P4 async cbr two-pass rfi spatial-aq
Minimum frame time set to 8.33333ms, based on minimum_fps_target 120 fps.
Desktop resolution [1920x1080], Display refresh rate [60Hz], Requested frame rate [60fps]
```

两条要注意：

1. **​`minimum_fps_target = 120`​**​ **与** ​**​`Requested frame rate [60fps]`​** ​ **不一致。**  Sunshine 按 120 fps 算最小帧时间（8.33 ms），实际只发 60 fps。目前不影响观感，但如果以后要稳 60，把 ​`fps`​ 列表和 ​`minimum_fps_target` 一起改成 60 更严谨。
2. **协商出来的是 H.264**（​`h264_nvenc`​ → 客户端 ​`format 0x1`​），不是 HEVC/AV1。RK3588 对 HEVC 也有硬解，想省带宽可以试 ​`hevc_mode` 提高优先级，但要客户端也支持且实测稳定。

## 四、网络侧

### 4.1 地址规划

|位置|地址|说明|
| ----------------| ----------------------| ----------------------------------------------|
|主机公网 IPv6|由 ​`PrefixOrigin=RouterAdvertisement`​ + ​`SuffixOrigin=Link` 决定|前缀由运营商下发，后缀随网卡走，重启一般不变|
|主机域名|`stream.yanghanlin.cn`|Cloudflare AAAA，TTL 60|
|Rock 公网 IPv6|`240e:399:f93:eac0::1a2b:3c4d/64`|用 ​`eui64`​ + ​`ipv6.token` 固定后缀，前缀变则变|
|Rock 内网 IPv4|`████/24`​，网关 ​`████`|有线|
|ZeroTier|主机 ​`████`​，Rock ​`192.168.195.5`|管理通道|

### 4.2 Cloudflare DDNS

主机侧由计划任务 ​`CloudflareDDNS-IPv6`​ 每 5 分钟跑一次脚本（​`C:\ddns\cf-ddns.ps1`）：

**取地址的规则**（顺序即优先级）：

1. `Get-NetIPAddress -AddressFamily IPv6`​，过滤 ​`fe80*`​（链路本地）、​`fd*`​（ULA）、​`::1`
2. 只留 ​`AddressState -eq 'Preferred'`​ 且非 ​`SkipAsSource`
3. 排序：​`SuffixOrigin`​ 为 ​`Link`​（最稳定）> ​`Dhcp`​ > ​`Random`​；同档再按 ​`PrefixOrigin=RouterAdvertisement`​、​`PreferredLifetime` 降序
4. 取第一个

**为什么不能随便取。**  主机上同时有三个 IPv6：​`SuffixOrigin=Link`​ 的稳定地址、​`SuffixOrigin=Random`​ 的临时地址（会轮换）、​`PrefixOrigin=Dhcp` 的地址。随手取一个可能取到临时地址，几小时后失效。

**更新逻辑**：先 ​`GET /zones?name=`​ 拿 zone id，再 ​`GET /zones/{id}/dns_records?type=AAAA&name=`​，一致就退出，不一致则 ​`PATCH`​ 已有记录或 ​`POST`​ 新建（​`proxied=false`​ 灰云，​`ttl=60`）。

**验证必须从外部看。**  本机 ​`nslookup`​ / ​`Resolve-DnsName`​ 会被 mihomo/Clash 的 TUN fake-ip 劫持，返回 ​`2001:2::2a1` 这种假地址（TTL 1）。正确做法是从 rock 查：

```bash
dig +short AAAA stream.yanghanlin.cn @1.1.1.1
```

### 4.3 Rock 端防火墙（ufw）

```
22/tcp                        ← ████（含 .1/.2）
53 tcp+udp                    ← ████、████
22/47984/47989 tcp            ← 240c::/16
47998/48000 udp               ← 240c::/16
```

要点：**客户端不在同一张网，所以放行的是主机所在运营商前缀** ​**​`240c::/16`​**，而不是内网段。换运营商/换城市要跟着改。

### 4.4 IPv6 稳定性

- Rock 侧：​`net.ipv6.conf.all.use_tempaddr = 0`​（关临时地址）、​`eui64`​ + ​`ipv6.token "::1a2b:3c4d"` 固定后缀
- 双网卡会打架：之前有线 ​`████`​ 和无线 ​`192.168.6.6`​ 同网段，IPv6 默认路由有两条；已经 ​`nmcli radio wifi off`​ + ​`autoconnect no` 关掉无线
- 前缀寿命：运营商下发 ​`valid_lft`​ 约 3600 s、​`preferred_lft`​ 约 1800 s。**前缀换了会话会断**，DDNS 只能保证「下次能连上」

## 五、客户端侧：Rock 5B+

### 5.1 系统前提

- Debian 12 + Rockchip 内核，用户 ​`radxa`​，桌面 X11（​`DISPLAY=:0`​，​`XAUTHORITY=/home/radxa/.Xauthority`）
- 自动登录（否则重启后没人登录，串流起不来；细节见 Rock5B+ 主文档）

### 5.2 ffmpeg-rockchip

必须先装，Moonlight 链接它才能用 RKMPP：

```bash
./configure --prefix=/usr --enable-shared --enable-gpl --enable-version3 \
  --enable-libdrm --enable-rkmpp --enable-rkrga \
  --enable-libx264 --enable-libx265 --enable-ffplay
```

装完 ​`ffmpeg -version`​ 应显示 ​`configuration:`​ 里带 ​`--enable-rkmpp --enable-rkrga`。

### 5.3 编译 Moonlight

```bash
git clone https://github.com/moonlight-stream/moonlight-qt.git
cd moonlight-qt && git submodule update --init --recursive
# 在 app/app.pro 里追加 ffmpeg 链接参数（见「Moonlight专项」）
qmake6 moonlight-qt.pro && make release -j$(nproc)
```

产物：​`app/moonlight`（约 35 MB）。

> 编译的逐步记录在兄弟文档「Moonlight专项」里，本文只写结论。

### 5.4 ​`Moonlight.conf`

路径：​`/home/radxa/.config/Moonlight Game Streaming Project/Moonlight.conf`

```ini
[General]
mdns=false

[Hosts]
1\hostname=TangSong
1\manualaddress=stream.yanghanlin.cn
1\manualport=47989
1\uuid=65360570-8B7C-4E37-8222-CF5707DFBFCC
```

**四个地址槽只留** ​**​`manualaddress`​**​ **，其余（** ​**​`ipv6address`​**​ **、** ​**​`localaddress`​**​ **、** ​**​`remoteaddress`​**​ **）必须清空**，否则会静默回退到别的路（原因见 2.4）。

### 5.5 启动器 ​`/home/radxa/bin/moonlight-stream.sh`

```bash
#!/bin/bash
# Moonlight 串流启动器：1080p60 / 30 Mbps / 全屏
# 日志写入固定路径，供控制台面板读取实时状态
export DISPLAY="${DISPLAY:-:0}"
export XAUTHORITY="${XAUTHORITY:-/home/radxa/.Xauthority}"
HOST="${1:-stream.yanghanlin.cn}"
APP="${2:-Desktop}"

LOG_DIR="$HOME/.cache"
LOG="$LOG_DIR/moonlight-live.log"
mkdir -p "$LOG_DIR"

# 超过 5 MB 就轮转，避免长时间串流把日志撑爆
if [ -f "$LOG" ]; then
  SIZE=$(stat -c %s "$LOG" 2>/dev/null || echo 0)
  if [ "$SIZE" -gt 5242880 ]; then
    tail -c 262144 "$LOG" > "$LOG.old" 2>/dev/null
    mv -f "$LOG.old" "$LOG"
  fi
fi

# 记录本次会话的开始事件，供控制台的串流面板统计
EVENT_LOG="$LOG_DIR/moonlight-events.jsonl"
if [ -f "$EVENT_LOG" ] && [ "$(stat -c %s "$EVENT_LOG" 2>/dev/null || echo 0)" -gt 1048576 ]; then
  tail -c 262144 "$EVENT_LOG" > "$EVENT_LOG.tmp" && mv -f "$EVENT_LOG.tmp" "$EVENT_LOG"
fi
LOG_OFFSET=$(stat -c %s "$LOG" 2>/dev/null || echo 0)
printf '{"ts":"%s","event":"start","host":"%s","app":"%s","pid":%d,"source":"script","logOffset":%d}\n' \
  "$(date -Iseconds)" "$HOST" "$APP" "$$" "$LOG_OFFSET" >> "$EVENT_LOG"

# 启动前把显示器固定到 60 Hz，与串流帧率 1:1 匹配
# （不这么做的话，显示器停在 180 Hz 时 VSync 节奏对不上，帧率会在 40~60 之间飘）
if [ -n "${DISPLAY:-}" ]; then
  {
    echo "--- $(date '+%H:%M:%S') 切换显示器到 60 Hz ---"
    xrandr --output DP-1 --mode 1920x1080 --rate 60 2>&1
    echo "退出码: $?"
    xrandr --current 2>&1 | grep '\*'
  } >> "$LOG" 2>&1
  sleep 0.3
fi

cd /home/radxa/moonlight-qt || exit 1
exec ./app/moonlight stream "$HOST" "$APP" \
  --resolution 1920x1080 \
  --fps 60 \
  --bitrate 30000 \
  --display-mode borderless --no-vsync --capture-system-keys always >> "$LOG" 2>&1
```

三个细节：

1. **日志路径固定**（​`~/.cache/moonlight-live.log`​），控制台面板 ​`tools/rock-console/metrics.mjs` 直接读它算码率/丢帧/会话时长。
2. **事件流** ​`~/.cache/moonlight-events.jsonl`​：启动器写 ​`start`​，看门狗写 ​`stop`​ 和 ​`watchdog_restart`​；​`logOffset` 让面板只解析本次会话新增的日志。
3. **​`xrandr --output DP-1`​**​ **这行现在会失败**——​`DP-1`​ 没接显示器（实际输出是 ​`DSI-1`​ 1280x800），日志里是 ​`cannot find mode 1920x1080`​、​`退出码: 1`​。它原本用于把高刷显示器钉到 60 Hz（不钉的话 VSync 节奏对不上，帧率会在 40–60 之间飘）。**接外接屏时才有效，留着不影响串流。**

### 5.6 显示

- 当前：​`DSI-1`​ 1280x800@60（8 寸 MIPI 屏），​`HDMI-1/2`​、​`DP-1` 全部 disconnected
- 串流是 1080p，面板是 800p，Moonlight 会缩放显示
- 如果要外接高刷屏，把启动器里的 ​`xrandr` 那行改成对应输出接口

### 5.7 音频：2K USB Camera

这块卡（​`2bdf:0294`​，ALSA ​`card 5`​）默认走 **Pro Audio** 档，暴露成 ​`Channel Map: aux0`​ 的裸节点。立体声流混进去位置对不上，**数据照常推进、但喇叭无声**——这是最坑的一点，因为所有指标都正常。

必须切到：

```
output:mono-fallback+input:mono-fallback
```

切换后 ​`Channel Map: mono`，应用流能正常下混。

由用户级服务 ​`~/.config/systemd/user/audio-usb-sink.service` 看守：

```ini
[Unit]
Description=把 2K USB Camera 固定在 mono-fallback 配置档并设为默认输出
After=pipewire.socket pipewire.service wireplumber.service

[Service]
Type=simple
ExecStart=/home/radxa/bin/audio-usb-sink.sh
Restart=always
RestartSec=5s
Nice=10

[Install]
WantedBy=default.target
```

脚本是一个看门狗，只做两件事——**设配置档、设默认输出**，永远不碰音量与静音：

1. 启动时等设备出现，设成 ​`output:mono-fallback+input:mono-fallback` 并设为默认 sink。
2. `pactl subscribe`​ 守着 ​`card`​ / ​`sink`​ / ​`server`​ 事件：配置档被改回去（重插、系统面板）、默认输出被切走（HDMI、板载耳机孔、别的应用抢默认）都会在 2 秒防抖后拉回来。**只听** ​**​`card`​**​ **事件是不够的**——默认输出被切走时只发 ​`sink` 事件。
3. 每 20 秒（​`read -t 20` 超时）兜底复查一次，事件漏掉也能自愈；订阅断开则记一条「订阅中断，2 秒后重连」再重连。

配置档判断要**整串比较**：​`output:mono-fallback`​ 与 ​`output:mono-fallback+input:mono-fallback`​ 是两个不同的档，只按子串 ​`mono-fallback`​ 匹配会把前者误判为已就位。日志 ​`~/.cache/audio-usb-sink.log`，只在真的改动时写一行。

**验证方式（别放测试音）** ：不要用 ​`paplay`​ / ​`aplay`​ 往这个 sink 放提示音来试——喇叭会直接响，很吵。只看三样就够：​`pactl list cards`​ 里该卡的 ​`Active Profile`​ 是否为 ​`output:mono-fallback+input:mono-fallback`​、​`Channel Map`​ 是否为 ​`mono`​、​`pactl get-default-sink`​ 是否指向它。要确认数据流是否推进，用 ​`parec` 抓一小段静音数据看长度变化即可。

持久化落在 WirePlumber：​`~/.local/state/wireplumber/default-profile`​ 记 ​`alsa_card.usb-…=output:mono-fallback+input:mono-fallback`​，​`default-nodes` 记默认 sink。

## 六、看门狗：把「卡死」和「画面静止」分开

### 6.1 为什么需要

两条真实故障：

1. 主机侧编码器/网络异常时，Moonlight 进程还在，画面冻住不动——进程不会退出，所以靠 ​`Restart=on-failure` 救不了。
2. 公网 IPv6 抖动时代码不退出，只是不再前进，表现为「永远停在最后一帧」。

### 6.2 v1 → v8 的演进（这段是本文最有价值的部分）

|版本|判据|为什么被推翻|
| ------| --------------------------------------| --------------------------------------------------------------------------------------------|
|v1|读日志里的 ​`frame N`|日志只在丢帧时写帧号，正常串流时不变 → **每 30 秒误杀**|
|v2|读 ZeroTier 网卡 ​`rx_bytes`|串流改走 IPv6 后不经 ZT 网卡 → 每 45 秒误杀|
|v3|读 ​`/proc/<pid>/io`​ 的 ​`rchar`|`rchar`​ 只统计 ​`read()`​，网络收包走 ​`recvmsg` 不计入 → 仍误杀（实测帧号已 7947 而 rchar 只有 1 KB/s）|
|v4|加会话事件记录|只解决统计，不解决判断|
|v5|事件去重 + ​`logOffset` 精确统计|同上|
|v6|改用**物理网卡** ​**​`rx_bytes`​**|方向对了，但阈值 300 KB 对静止画面过敏|
|v7|加 90 秒启动宽限期 + 网卡重建兜底|减少启动瞬间误杀|
|**v8**|流量低 **且** 进程 CPU 时间不涨，连续 4 次|当前版本|

**核心洞察**：静止画面时 H.264 码率接近 0（实测 15 秒只有 15–48 KB），但**解码仍在按帧跑，进程 CPU 时间会持续增长**；真卡死时 CPU 时间几乎不动。所以「流量 + CPU」两个判据取与，才能把「画面静止」和「串流卡死」分开。

### 6.3 v8 的判据

```bash
INTERVAL=15                    # 每 15 秒采样一次
MIN_BYTES_PER_INTERVAL=60000   # 物理网卡 15 秒内至少收到 60 KB（≈32 kbps）
MIN_CPU_TICKS=20               # 进程 utime+stime 至少涨 20 tick（0.2 秒）
STALL_LIMIT=4                  # 连续 4 次才重启（60 秒）

delta=$(rx_bytes 增量)
cpu_delta=$(cpu_ticks 增量)
if [ "$delta" -lt "$MIN_BYTES_PER_INTERVAL" ] && [ "$cpu_delta" -lt "$MIN_CPU_TICKS" ]; then
  stall_count=$((stall_count + 1))
else
  stall_count=0
fi
```

另外两个保护：

- **启动宽限期 90 秒**：刚起来的会话还在握手 / 请求 IDR，头 90 秒不判
- **网卡自动识别**：从 Moonlight 参数里取目标地址，​`ip route get` 查出口网卡；查不到就用默认路由，网卡重建后会自动重查

### 6.4 事件流格式

```json
{"ts":"2026-11-03T00:01:05+08:00","event":"start","host":"stream.yanghanlin.cn","app":"Desktop","pid":12345,"source":"script","logOffset":4096}
{"ts":"2026-11-03T00:12:30+08:00","event":"stop","pid":12345,"elapsedSeconds":685,"resolution":"1920x1080x60","bitrateKbps":30000,"droppedFrames":0}
{"ts":"2026-11-03T00:20:00+08:00","event":"watchdog_restart","pid":12345}
```

`stop` 由看门狗在轮询发现进程消失时补写，并带上从本次日志解析出的分辨率/码率/丢帧数——控制台「串流时段」面板的统计就来自这里。

### 6.5 systemd 单元

`/etc/systemd/system/moonlight-watchdog.service`：

```ini
[Unit]
Description=Moonlight stream watchdog
After=graphical.target

[Service]
Type=simple
User=radxa
Environment=DISPLAY=:0
Environment=XAUTHORITY=/home/radxa/.Xauthority
Environment=HOME=/home/radxa
ExecStart=/home/radxa/bin/moonlight-watchdog.sh
Restart=always
RestartSec=10
Nice=5

[Install]
WantedBy=graphical.target
```

改脚本后重启方式：​`pkill -f "[m]oonlight-watchdog.sh"`​（方括号避免匹配到 ssh 自己的命令行，否则连接会被打断），systemd 会按 ​`Restart=always` 拉起来。

## 七、一次完整会话的时序

1. 用户在 Rock 桌面双击 ​`Moonlight.desktop`​ → ​`Exec=/home/radxa/bin/moonlight-stream.sh`
2. 启动器轮转日志、写 ​`start`​ 事件（含 ​`logOffset`）
3. `xrandr`​ 尝试钉 60 Hz（当前 ​`DP-1` 不存在，失败但不影响）
4. `moonlight stream stream.yanghanlin.cn Desktop`​：解析 AAAA → 连 ​`:47984`​ 拿控制信息 → ​`:47989`
5. Sunshine 收到请求 → 创建 VDD 1920x1080 → 启动 NVENC（H.264 CBR 30 Mbps）→ RTSP 在 ​`:48010` 建立
6. Rock 端 ​`h264_rkmpp`​ 硬解 → 送 SDL → ​`DSI-1` 显示
7. 音频：Sunshine 采集 ​`F32 48000 2.0` → Opus 512 kbps → Rock 用 PipeWire 播放到 mono-fallback sink
8. 退出（用户断连 / Ctrl+C / 网络断）→ 进程结束 → 看门狗下一次轮询发现 → 写 ​`stop` 事件（带分辨率/码率/丢帧）
9. Sunshine 销毁 VDD、恢复原显示拓扑

看门狗平时什么都不做，只在第 5–7 步连续 60 秒「既没流量也没 CPU 进展」时 ​`pkill` 并重新拉起。

## 八、参数与调优对照

### 8.1 当前参数

|项|值|说明|
| ----------| ----------------------------------| ------------------------------------|
|分辨率|1920x1080|与 VDD 的 EDID 档位对齐|
|帧率|60|120 对公网路径压力过大|
|码率|30000 kbps|主机上行的 60% 经验值|
|显示模式|borderless|全屏无边框|
|VSync|关（​`--no-vsync`）|已在显示器侧钉 60 Hz，避免双重节拍|
|编码器|h264_nvenc P4 async cbr two-pass|低延迟预设|
|解码器|h264_rkmpp|RK3588 硬件|
|音频|Opus 48 kHz 2ch 512 kbps|输出混成单声道|

### 8.2 历次实验（为什么不是别的值）

|尝试|结果|
| ---------------------------| --------------------------------------------|
|1080p120 / 70 Mbps|20 分钟被看门狗杀 3 次，​`Waiting for IDR` 1900 次|
|1080p60 / 30 Mbps（当前）|75 s / 46 s 会话 0 丢帧|
|走 ZeroTier|延迟 4 ms 但会中继降级，带宽与管理通道争抢|
|走 mDNS 发现的 ​`████`|实际就是 ZT，已通过 ​`mdns=false` 禁掉|

## 九、排障树

|症状|先看哪里|常见原因|
| ----------------------| ------------------------------------------| -----------------------------------------------|
|连不上（​`Unable to connect`）|Rock：​`dig +short AAAA stream.yanghanlin.cn @1.1.1.1`|DDNS 没更新 / 主机下线 / ufw 拦了|
|能连上但黑屏|Sunshine 日志有没有 ​`Creating encoder`|VDD 没起来 / 显卡被别的程序占满|
|有画面无声音|Rock：​`pactl get-default-sink`|卡回到 pro-audio 档 / sink 不是 mono-fallback|
|卡顿、码率抖动|看「Waiting for IDR」「Network dropped」|上行带宽不够 → 降码率|
|频繁被重启|`~/.cache/watchdog.log` 的「流量偏低」行|阈值过敏（v8 已修）/ 真断流|
|延迟高|`ip -6 route get <host>`|走了 ZeroTier 或 IPv4 回退|
|主机自检正常但连不上|Windows 防火墙 / 端口监听|防火墙规则被重置|

**判断 DNS 一定要从 Rock 侧或 Cloudflare API 侧看**，本机解析会被 mihomo 的 fake-ip 骗。

## 十、从零复刻清单

- [ ] 主机：装 Sunshine，配 ​`sunshine.conf`​（至少 ​`adapter_name`​、​`address_family=both`）
- [ ] 主机：装 VDD，配 ​`vdd_settings.xml` 的 GPU 与分辨率
- [ ] 主机：确认 ​`sunshine.log`​ 里能出现 ​`Creating encoder [h264_nvenc]`
- [ ] 主机：IPv6 前缀确认，写 DDNS 脚本 + 计划任务，​`dig` 从外部验证
- [ ] 主机：防火墙放行 47984/47989/48010/47990 与 UDP
- [ ] Rock：装 ​`ffmpeg-rockchip`​（​`--enable-rkmpp --enable-rkrga`）
- [ ] Rock：编译 Moonlight，产物 ​`app/moonlight`
- [ ] Rock：​`Moonlight.conf`​ 只留 ​`manualaddress`​，​`mdns=false`
- [ ] Rock：写启动器，固定日志路径与事件流
- [ ] Rock：ufw 放行客户端来源前缀
- [ ] Rock：音频卡切 ​`mono-fallback`​，写 ​`audio-usb-sink.service`
- [ ] Rock：写看门狗 v8，装 ​`moonlight-watchdog.service`
- [ ] 端到端：双击桌面图标，确认「有画面 + 有声音 + 0 丢帧」
- [ ] 观测：​`tail ~/.cache/moonlight-events.jsonl`​ 有 ​`start`​/​`stop`，控制台面板有数据

## 十一、已知问题与限制

1. **主机** ​**​`minimum_fps_target=120`​**​ **与 60 fps 不匹配**：Sunshine 按 8.33 ms 算最小帧时间，实际发 60 fps。不影响观感，但语义不对，可改成 60。
2. **启动器里的** ​**​`xrandr --output DP-1`​**​ **已失效**：当前没有 DP 输出，每次启动都会在日志里留一条失败记录。接外接屏时才有效。
3. **​`DSI-1`​**​ **只有 1280x800**：串流 1080p 会被缩放，不是点对点。
4. **IPv6 前缀由运营商控制**：前缀一换，会话中断；DDNS 只解决「下次能连上」。要中途自愈只能上 ZeroTier（但那又回到中继问题）。
5. **桌面图标描述过时**：​`Moonlight.desktop` 里还写着「1080p60 10Mbps」，实际是 30 Mbps。
6. **ZeroTier 转发路由**：Rock 侧 ​`ip -4 route`​ 里没有 ​`████` 的转发条目，跨网段访问要走主机侧持久路由。

## 十二、变更记录

- **2026-07-26**：最初设想（基于 ZeroTier + 个人路由，宿舍串实验室）。
- **2026-08-24**：这篇文档建立，只留了需求描述。
- **2026-10-24**：Rock 端 Moonlight 6.2.0 编译完成。
- **2026-11-02**：发现 70 Mbps 被看门狗反复误杀，降到 1080p60 / 30 Mbps；看门狗升到 v8（流量 + CPU 双判据）。
- **2026-11-03**：主机挂 Cloudflare DDNS（​`stream.yanghanlin.cn`）；Rock 关 mDNS、清空回退地址，强制走 IPv6；Rock 关无线网卡、固定 IPv6 后缀；实测 0 丢帧。
- **2026-11-03（本次）**  ：把散落的参数、脚本、判据演进整理成这份可复刻文档。
- **2026-11-03（同日）**  ：1.2 拓扑图由 ASCII 框线改为 Mermaid（ASCII 在思源里因中英文字宽不等必然错位）。
- **2026-11-03（同日）**  ：音频守护升级为看门狗——除 ​`card`​ 事件外同时监听 ​`sink`​ / ​`server`​ 事件（默认输出被切走只发 ​`sink`​ 事件），并加 20 秒周期兜底；配置档改为整串比较，避免把 ​`output:mono-fallback` 误判为已就位。仍然不碰音量。

---

## 相关文档

- [Moonlight专项](/siyuan/其他笔记/Rock5B+/Moonlight专项/) —— 编译步骤 1–6
- [Rock5B+](/siyuan/其他笔记/Rock5B+/) —— 刷机、系统、ffmpeg-rockchip 安装
- 个人路由配置记录 —— 三张网、IPv6、ZeroTier、DDNS 全貌
- [OpenWrt + ZeroTier 个人组网完整方案](/siyuan/其他笔记/计算机网络/OpenWrt-+-ZeroTier-个人组网完整方案/)
- [ZeroTier专项](/siyuan/其他笔记/计算机网络/学习文档/ZeroTier专项/)

<section class="siyuan-references" aria-label="文档引用">

## 文档关系

### 本文引用
- [Moonlight专项](/siyuan/其他笔记/Rock5B+/Moonlight专项/)
- [OpenWrt + ZeroTier 个人组网完整方案](/siyuan/其他笔记/计算机网络/OpenWrt-+-ZeroTier-个人组网完整方案/)
- [Rock5B+](/siyuan/其他笔记/Rock5B+/)
- [ZeroTier专项](/siyuan/其他笔记/计算机网络/学习文档/ZeroTier专项/)

### 反向引用
- [其他笔记](/siyuan/其他笔记/)
- [学习笔记](/siyuan/)

</section>
