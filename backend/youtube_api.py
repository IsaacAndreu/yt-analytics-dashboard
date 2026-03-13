from datetime import date, timedelta
from .auth import get_youtube_service, get_analytics_service

def fetch_channel_info(token_json: str) -> dict:
    yt = get_youtube_service(token_json)
    res = yt.channels().list(part='snippet,statistics', mine=True).execute()
    items = res.get('items', [])
    if not items:
        return {}
    item = items[0]
    snippet = item['snippet']
    stats = item['statistics']
    return {
        'id': item['id'],
        'name': snippet['title'],
        'thumbnail': snippet['thumbnails']['default']['url'],
        'subscribers': int(stats.get('subscriberCount', 0)),
        'total_views': int(stats.get('viewCount', 0)),
        'video_count': int(stats.get('videoCount', 0)),
    }

def fetch_videos(token_json: str, channel_id: str) -> list:
    yt = get_youtube_service(token_json)

    # Obtener uploads playlist (incluye privados y programados)
    ch_res = yt.channels().list(part='contentDetails', mine=True).execute()
    uploads_playlist = ch_res['items'][0]['contentDetails']['relatedPlaylists']['uploads']

    videos = []
    next_page = None

    while True:
        params = {
            'part': 'snippet,status',
            'playlistId': uploads_playlist,
            'maxResults': 50,
        }
        if next_page:
            params['pageToken'] = next_page

        res = yt.playlistItems().list(**params).execute()
        video_ids = [i['snippet']['resourceId']['videoId'] for i in res.get('items', [])]

        if video_ids:
            details = yt.videos().list(
                part='snippet,statistics,contentDetails,status',
                id=','.join(video_ids)
            ).execute()

            for v in details.get('items', []):
                snippet = v['snippet']
                stats = v.get('statistics', {})
                status = v.get('status', {})
                content = v.get('contentDetails', {})

                published = snippet.get('publishedAt', '')
                scheduled = status.get('publishAt', '')

                videos.append({
                    'id': v['id'],
                    'channel_id': channel_id,
                    'title': snippet['title'],
                    'status': status.get('uploadStatus', 'unknown'),
                    'privacy': status.get('privacyStatus', 'unknown'),
                    'published_at': published,
                    'scheduled_at': scheduled,
                    'thumbnail': snippet['thumbnails'].get('medium', {}).get('url', ''),
                    'views': int(stats.get('viewCount', 0)),
                    'likes': int(stats.get('likeCount', 0)),
                    'comments': int(stats.get('commentCount', 0)),
                    'duration': content.get('duration', ''),
                })

        next_page = res.get('nextPageToken')
        if not next_page:
            break

    return videos

def fetch_analytics(token_json: str, channel_id: str, days: int = 30) -> list:
    analytics = get_analytics_service(token_json)
    end_date = date.today().isoformat()
    start_date = (date.today() - timedelta(days=days)).isoformat()

    try:
        res = analytics.reports().query(
            ids=f'channel=={channel_id}',
            startDate=start_date,
            endDate=end_date,
            metrics='views,engagedViews,estimatedMinutesWatched,estimatedRevenue,impressions,impressionsClickThroughRate',
            dimensions='day',
            sort='day',
        ).execute()
    except Exception:
        try:
            res = analytics.reports().query(
                ids=f'channel=={channel_id}',
                startDate=start_date,
                endDate=end_date,
                metrics='views,engagedViews,estimatedMinutesWatched,estimatedRevenue',
                dimensions='day',
                sort='day',
            ).execute()
        except Exception:
            try:
                res = analytics.reports().query(
                    ids=f'channel=={channel_id}',
                    startDate=start_date,
                    endDate=end_date,
                    metrics='views,engagedViews,estimatedMinutesWatched',
                    dimensions='day',
                    sort='day',
                ).execute()
            except Exception:
                res = analytics.reports().query(
                    ids=f'channel=={channel_id}',
                    startDate=start_date,
                    endDate=end_date,
                    metrics='views,estimatedMinutesWatched',
                    dimensions='day',
                    sort='day',
                ).execute()

    rows = res.get('rows', [])
    headers = [h['name'] for h in res.get('columnHeaders', [])]
    result = []
    for row in rows:
        entry = dict(zip(headers, row))
        result.append({
            'date': entry.get('day', ''),
            'views': int(entry.get('views', 0)),
            'engaged_views': int(entry.get('engagedViews', 0)),
            'watch_time_minutes': float(entry.get('estimatedMinutesWatched', 0)),
            'estimated_revenue': float(entry.get('estimatedRevenue', 0)),
            'impressions': int(entry.get('impressions', 0)),
            'ctr': round(float(entry.get('impressionsClickThroughRate', 0)) * 100, 2),
        })
    return result

def fetch_monthly_stats(token_json: str, channel_id: str, months: int = 12) -> list:
    # Fetch daily data and aggregate by month
    daily = fetch_analytics(token_json, channel_id, days=months * 31)
    aggregated = {}
    for row in daily:
        month_key = row['date'][:7]  # "YYYY-MM"
        if month_key not in aggregated:
            aggregated[month_key] = {'views': 0, 'engaged_views': 0, 'watch_time_minutes': 0.0, 'estimated_revenue': 0.0}
        aggregated[month_key]['views'] += row['views']
        aggregated[month_key]['engaged_views'] += row['engaged_views']
        aggregated[month_key]['watch_time_minutes'] += row['watch_time_minutes']
        aggregated[month_key]['estimated_revenue'] += row['estimated_revenue']

    result = []
    for month_key in sorted(aggregated.keys()):
        m = aggregated[month_key]
        result.append({
            'month': month_key,
            'views': m['views'],
            'engaged_views': m['engaged_views'],
            'watch_time_hours': round(m['watch_time_minutes'] / 60, 1),
            'estimated_revenue': round(m['estimated_revenue'], 2),
        })
    return result

def fetch_today_stats(token_json: str, channel_id: str) -> dict:
    rows = fetch_analytics(token_json, channel_id, days=1)
    if rows:
        return rows[-1]
    return {
        'date': date.today().isoformat(),
        'views': 0,
        'engaged_views': 0,
        'watch_time_minutes': 0,
        'estimated_revenue': 0,
    }
