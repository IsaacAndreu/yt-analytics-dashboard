import json
import sqlite3
import smtplib
import os
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from datetime import date, datetime, timedelta
from apscheduler.schedulers.background import BackgroundScheduler
from dotenv import load_dotenv
from .database import get_db
from .youtube_api import fetch_analytics, fetch_videos, fetch_channel_info

load_dotenv()

scheduler = BackgroundScheduler()

MILESTONES = [1000, 10000, 50000, 100000, 500000, 1000000, 5000000, 10000000]

def _fmt(n):
    if n >= 1_000_000: return f"{n/1_000_000:.1f}M"
    if n >= 1_000: return f"{n/1_000:.0f}K"
    return str(n)

def _get_email_cfg():
    return {
        'from': os.getenv('ALERT_EMAIL_FROM'),
        'password': os.getenv('ALERT_EMAIL_PASSWORD'),
        'to': os.getenv('ALERT_EMAIL_TO'),
        'host': os.getenv('ALERT_SMTP_HOST', 'smtp.gmail.com'),
        'port': int(os.getenv('ALERT_SMTP_PORT', '587')),
    }

def _send_email(subject, body_html, cfg):
    msg = MIMEMultipart('alternative')
    msg['Subject'] = subject
    msg['From'] = cfg['from']
    msg['To'] = cfg['to']
    msg.attach(MIMEText(body_html, 'html'))
    with smtplib.SMTP(cfg['host'], cfg['port']) as server:
        server.starttls()
        server.login(cfg['from'], cfg['password'])
        server.sendmail(cfg['from'], cfg['to'], msg.as_string())

# ─── EXISTING JOBS ────────────────────────────────────────────────────────────

def save_daily_stats():
    conn = get_db()
    channels = conn.execute('SELECT id, token_json FROM channels').fetchall()
    conn.close()

    for ch in channels:
        channel_id = ch['id']
        token_json = ch['token_json']
        try:
            rows = fetch_analytics(token_json, channel_id, days=2)
            today = date.today().isoformat()
            for row in rows:
                if row['date'] == today:
                    conn = get_db()
                    conn.execute('''
                        INSERT OR REPLACE INTO daily_stats
                        (channel_id, date, views, watch_time_minutes, estimated_revenue, impressions, ctr)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                    ''', (
                        channel_id, row['date'], row['views'],
                        row['watch_time_minutes'], row['estimated_revenue'],
                        row['impressions'], row['ctr']
                    ))
                    conn.commit()
                    conn.close()
                    break
        except Exception as e:
            print(f"[Scheduler] Error guardando stats para {channel_id}: {e}")

def sync_videos():
    conn = get_db()
    channels = conn.execute('SELECT id, token_json FROM channels').fetchall()
    conn.close()

    for ch in channels:
        channel_id = ch['id']
        token_json = ch['token_json']
        try:
            videos = fetch_videos(token_json, channel_id)
            conn = get_db()
            for v in videos:
                conn.execute('''
                    INSERT OR REPLACE INTO videos
                    (id, channel_id, title, status, published_at, scheduled_at, thumbnail, views, likes, comments, duration, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                ''', (
                    v['id'], v['channel_id'], v['title'], v['status'],
                    v['published_at'], v['scheduled_at'], v['thumbnail'],
                    v['views'], v['likes'], v['comments'], v['duration']
                ))
            conn.commit()
            conn.close()
        except Exception as e:
            print(f"[Scheduler] Error sincronizando videos para {channel_id}: {e}")

# ─── ALERT: NO SCHEDULED VIDEOS ───────────────────────────────────────────────

def check_scheduled_alerts():
    """Envía email si algún canal no tiene vídeos programados para hoy o en adelante."""
    cfg = _get_email_cfg()
    if not cfg['from'] or not cfg['password'] or not cfg['to']:
        print("[Scheduler] Alerta email no configurada (falta .env)")
        return

    conn = get_db()
    channels = conn.execute('SELECT id, name FROM channels').fetchall()
    channels_without_schedule = []
    today = date.today().isoformat()

    for ch in channels:
        row = conn.execute(
            "SELECT COUNT(*) as cnt FROM videos WHERE channel_id = ? AND scheduled_at >= ? AND scheduled_at != ''",
            (ch['id'], today)
        ).fetchone()
        if row['cnt'] == 0:
            channels_without_schedule.append(ch['name'])
    conn.close()

    if not channels_without_schedule:
        print("[Scheduler] Todos los canales tienen vídeos programados.")
        return

    channel_list_html = "".join(f"<li style='margin:6px 0'><strong>{n}</strong></li>" for n in channels_without_schedule)
    body_html = f"""
<html><body style="font-family:sans-serif;color:#222;max-width:500px;margin:0 auto;padding:24px">
<h2 style="color:#c00">⚠️ Canales sin vídeos programados</h2>
<p>Hoy <strong>{today}</strong> los siguientes canales no tienen ningún vídeo programado:</p>
<ul>{channel_list_html}</ul>
<p>Recuerda programar contenido para mantener la consistencia en tus canales.</p>
<hr style="margin-top:24px;border:none;border-top:1px solid #eee"/>
<p style="font-size:12px;color:#888">— YouTube Dashboard</p>
</body></html>"""

    try:
        _send_email(f"⚠️ {len(channels_without_schedule)} canal(es) sin vídeos programados — {today}", body_html, cfg)
        print(f"[Scheduler] Alerta de programación enviada: {len(channels_without_schedule)} canal(es)")
    except Exception as e:
        print(f"[Scheduler] Error enviando alerta de programación: {e}")

# ─── WEEKLY REPORT ────────────────────────────────────────────────────────────

def weekly_report():
    """Envía informe semanal con estadísticas de todos los canales."""
    cfg = _get_email_cfg()
    if not cfg['from'] or not cfg['password'] or not cfg['to']:
        print("[Scheduler] Informe semanal: email no configurado")
        return

    conn = get_db()
    channels = conn.execute('SELECT id, name, token_json FROM channels').fetchall()
    conn.close()
    if not channels:
        return

    today = date.today().isoformat()
    week_ago = (date.today() - timedelta(days=7)).isoformat()
    rows_html = ''
    totals = {'views': 0, 'engaged_views': 0, 'revenue': 0.0, 'watch_h': 0.0}

    for ch in channels:
        try:
            data = fetch_analytics(ch['token_json'], ch['id'], days=7)
            views = sum(r.get('views', 0) for r in data)
            engaged = sum(r.get('engaged_views', 0) for r in data)
            revenue = sum(r.get('estimated_revenue', 0.0) for r in data)
            watch_h = sum(r.get('watch_time_minutes', 0) for r in data) / 60
            rpm = round((revenue / engaged * 1000), 2) if engaged else 0
            totals['views'] += views
            totals['engaged_views'] += engaged
            totals['revenue'] += revenue
            totals['watch_h'] += watch_h
            rows_html += f"""
            <tr>
              <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;font-weight:500">{ch['name']}</td>
              <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;text-align:right">{views:,}</td>
              <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;text-align:right;color:#9b59b6">{engaged:,}</td>
              <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;text-align:right">{watch_h:.1f}h</td>
              <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;text-align:right;color:#2ecc71">€{revenue:.2f}</td>
              <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;text-align:right;color:#f39c12">€{rpm:.2f}</td>
            </tr>"""
        except Exception as e:
            rows_html += f"""
            <tr>
              <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;font-weight:500">{ch['name']}</td>
              <td colspan="5" style="padding:10px 14px;border-bottom:1px solid #2a2a2a;color:#666">Sin datos disponibles</td>
            </tr>"""

    total_rpm = round((totals['revenue'] / totals['engaged_views'] * 1000), 2) if totals['engaged_views'] else 0
    th = "style='padding:12px 14px;text-align:right;font-size:11px;text-transform:uppercase;letter-spacing:0.5px;color:#888'"
    th_l = "style='padding:12px 14px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.5px;color:#888'"

    body_html = f"""
<html>
<body style="font-family:sans-serif;background:#0f0f0f;color:#e8e8e8;max-width:640px;margin:0 auto;padding:24px">
<h2 style="color:#ff0000;margin-bottom:4px">📊 Informe semanal YouTube</h2>
<p style="color:#888;font-size:13px;margin-bottom:24px">{week_ago} → {today}</p>
<div style="background:#1a1a1a;border-radius:12px;overflow:hidden;border:1px solid #2a2a2a">
<table style="width:100%;border-collapse:collapse;font-size:14px">
<thead><tr style="background:#242424">
  <th {th_l}>Canal</th><th {th}>Vistas</th><th {th}>V.Interesadas</th>
  <th {th}>Watch Time</th><th {th}>Ingresos</th><th {th}>RPM</th>
</tr></thead>
<tbody>{rows_html}</tbody>
<tfoot><tr style="background:#242424;font-weight:700">
  <td style="padding:12px 14px">TOTAL</td>
  <td style="padding:12px 14px;text-align:right">{totals['views']:,}</td>
  <td style="padding:12px 14px;text-align:right;color:#9b59b6">{totals['engaged_views']:,}</td>
  <td style="padding:12px 14px;text-align:right">{totals['watch_h']:.1f}h</td>
  <td style="padding:12px 14px;text-align:right;color:#2ecc71">€{totals['revenue']:.2f}</td>
  <td style="padding:12px 14px;text-align:right;color:#f39c12">€{total_rpm:.2f}</td>
</tr></tfoot>
</table>
</div>
<p style="font-size:11px;color:#555;margin-top:16px">⚠️ Ingresos = estimación preliminar · RPM = €/1.000 vistas interesadas</p>
<p style="font-size:11px;color:#555;margin-top:4px">— YouTube Dashboard</p>
</body></html>"""

    try:
        _send_email(f"📊 Informe semanal YouTube — {today}", body_html, cfg)
        print("[Scheduler] Informe semanal enviado")
    except Exception as e:
        print(f"[Scheduler] Error enviando informe semanal: {e}")

# ─── MILESTONE ALERTS ────────────────────────────────────────────────────────

def check_milestone_alerts():
    """Envía email cuando un canal supera un hito de suscriptores."""
    cfg = _get_email_cfg()
    if not cfg['from'] or not cfg['password'] or not cfg['to']:
        return

    conn = get_db()
    channels = conn.execute('SELECT id, name, token_json, milestone_alerted FROM channels').fetchall()
    conn.close()

    for ch in channels:
        try:
            info = fetch_channel_info(ch['token_json'])
            subs = info.get('subscribers', 0)
            alerted = set(json.loads(ch['milestone_alerted'] or '[]'))
            newly_reached = [m for m in MILESTONES if subs >= m and m not in alerted]
            if not newly_reached:
                continue
            for milestone in newly_reached:
                body_html = f"""
<html>
<body style="font-family:sans-serif;color:#222;max-width:500px;margin:0 auto;padding:24px;text-align:center">
<p style="font-size:64px;margin:0">🎉</p>
<h2 style="color:#ff0000">¡Hito alcanzado!</h2>
<p style="font-size:18px"><strong>{ch['name']}</strong> ha superado los</p>
<h1 style="font-size:60px;color:#ff0000;margin:8px 0">{_fmt(milestone)}</h1>
<p style="font-size:16px;color:#555">suscriptores 🚀</p>
<p style="font-size:14px;color:#888;margin-top:20px">Suscriptores actuales: {subs:,}</p>
<hr style="margin-top:24px;border:none;border-top:1px solid #eee"/>
<p style="font-size:11px;color:#888">— YouTube Dashboard</p>
</body></html>"""
                try:
                    _send_email(f"🎉 {ch['name']} superó los {_fmt(milestone)} suscriptores!", body_html, cfg)
                    print(f"[Scheduler] Hito enviado: {ch['name']} → {_fmt(milestone)}")
                except Exception as e:
                    print(f"[Scheduler] Error enviando hito: {e}")
                alerted.add(milestone)

            conn2 = get_db()
            conn2.execute('UPDATE channels SET milestone_alerted = ? WHERE id = ?',
                         (json.dumps(list(alerted)), ch['id']))
            conn2.commit()
            conn2.close()
        except Exception as e:
            print(f"[Scheduler] Error comprobando hitos para {ch['id']}: {e}")

# ─── PERFORMANCE ALERTS ───────────────────────────────────────────────────────

def check_performance_alerts():
    """Alerta si un vídeo publicado hace 48-96h tiene menos del 20% de vistas respecto a la media del canal."""
    cfg = _get_email_cfg()
    if not cfg['from'] or not cfg['password'] or not cfg['to']:
        return

    conn = get_db()
    channels = conn.execute('SELECT id, name FROM channels').fetchall()
    underperforming = []
    now = datetime.utcnow()

    for ch in channels:
        avg_row = conn.execute(
            "SELECT AVG(views) as avg_v FROM (SELECT views FROM videos WHERE channel_id = ? AND status = 'processed' AND views > 0 ORDER BY published_at DESC LIMIT 30)",
            (ch['id'],)
        ).fetchone()
        avg_views = avg_row['avg_v'] or 0
        if avg_views < 200:
            continue

        cutoff_new = (now - timedelta(hours=48)).isoformat()
        cutoff_old = (now - timedelta(hours=96)).isoformat()
        videos = conn.execute(
            "SELECT title, views, published_at FROM videos WHERE channel_id = ? AND status = 'processed' AND published_at BETWEEN ? AND ?",
            (ch['id'], cutoff_old, cutoff_new)
        ).fetchall()

        for v in videos:
            if v['views'] < avg_views * 0.20:
                underperforming.append({
                    'channel': ch['name'],
                    'title': v['title'],
                    'views': v['views'],
                    'avg': int(avg_views),
                })
    conn.close()

    if not underperforming:
        return

    rows_html = "".join(f"""
    <tr>
      <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a">{v['channel']}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a">{v['title'][:55]}{'…' if len(v['title'])>55 else ''}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;text-align:right;color:#e74c3c">{v['views']:,}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #2a2a2a;text-align:right;color:#888">{v['avg']:,}</td>
    </tr>""" for v in underperforming)

    today = date.today().isoformat()
    body_html = f"""
<html>
<body style="font-family:sans-serif;background:#0f0f0f;color:#e8e8e8;max-width:620px;margin:0 auto;padding:24px">
<h2 style="color:#e74c3c">📉 Vídeos con bajo rendimiento</h2>
<p style="color:#888;font-size:13px;margin-bottom:20px">Publicados hace 48-96h con menos del 20% de vistas respecto a la media del canal:</p>
<div style="background:#1a1a1a;border-radius:12px;overflow:hidden;border:1px solid #2a2a2a">
<table style="width:100%;border-collapse:collapse;font-size:13px">
<thead><tr style="background:#242424">
  <th style="padding:10px 14px;text-align:left;color:#888;font-size:11px;text-transform:uppercase">Canal</th>
  <th style="padding:10px 14px;text-align:left;color:#888;font-size:11px;text-transform:uppercase">Vídeo</th>
  <th style="padding:10px 14px;text-align:right;color:#888;font-size:11px;text-transform:uppercase">Vistas</th>
  <th style="padding:10px 14px;text-align:right;color:#888;font-size:11px;text-transform:uppercase">Media canal</th>
</tr></thead>
<tbody>{rows_html}</tbody>
</table>
</div>
<p style="font-size:12px;color:#555;margin-top:16px">💡 Considera cambiar la miniatura o el título para mejorar el CTR.</p>
<p style="font-size:11px;color:#555">— YouTube Dashboard</p>
</body></html>"""

    try:
        _send_email(f"📉 {len(underperforming)} vídeo(s) con bajo rendimiento — {today}", body_html, cfg)
        print(f"[Scheduler] Alerta rendimiento enviada: {len(underperforming)} vídeo(s)")
    except Exception as e:
        print(f"[Scheduler] Error enviando alerta rendimiento: {e}")

# ─── START ────────────────────────────────────────────────────────────────────

def start_scheduler():
    scheduler.add_job(save_daily_stats, 'cron', hour=23, minute=0, id='daily_stats')
    scheduler.add_job(sync_videos, 'interval', hours=6, id='sync_videos')
    scheduler.add_job(check_scheduled_alerts, 'cron', hour=9, minute=0, id='scheduled_alerts')
    scheduler.add_job(weekly_report, 'cron', day_of_week='sun', hour=9, minute=0, id='weekly_report')
    scheduler.add_job(check_milestone_alerts, 'cron', hour=8, minute=0, id='milestone_alerts')
    scheduler.add_job(check_performance_alerts, 'cron', hour=12, minute=0, id='performance_alerts')
    scheduler.start()
    print("[Scheduler] Iniciado: stats 23h · sync cada 6h · alertas 9h · informe semanal dom 9h · hitos 8h · rendimiento 12h")
