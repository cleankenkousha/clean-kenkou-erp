import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region, *',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// 画像URLの最大数（悪用防止）
const MAX_IMAGE_URLS = 20
// 画像の最大サイズ（バイト）: 10MB
const MAX_IMAGE_SIZE = 10 * 1024 * 1024

/**
 * 画像URLからBase64データを取得する
 * Gemini API の inlineData 形式で返す
 */
async function fetchImageAsBase64(url: string): Promise<{ mimeType: string; data: string } | null> {
  try {
    const response = await fetch(url, {
      headers: { 'Accept': 'image/*' },
    })

    if (!response.ok) {
      console.warn(`画像取得失敗 (HTTP ${response.status}): ${url}`)
      return null
    }

    const contentType = response.headers.get('content-type') || 'image/jpeg'
    const arrayBuffer = await response.arrayBuffer()

    // サイズチェック
    if (arrayBuffer.byteLength > MAX_IMAGE_SIZE) {
      console.warn(`画像サイズ超過 (${(arrayBuffer.byteLength / 1024 / 1024).toFixed(1)}MB): ${url}`)
      return null
    }

    // ArrayBuffer → Base64 変換
    const uint8Array = new Uint8Array(arrayBuffer)
    let binary = ''
    for (let i = 0; i < uint8Array.byteLength; i++) {
      binary += String.fromCharCode(uint8Array[i])
    }
    const base64Data = btoa(binary)

    // MIME タイプの正規化
    const mimeType = contentType.split(';')[0].trim()
    const validMimeTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
    const safeMimeType = validMimeTypes.includes(mimeType) ? mimeType : 'image/jpeg'

    return { mimeType: safeMimeType, data: base64Data }
  } catch (err) {
    console.warn(`画像取得例外: ${url}`, err)
    return null
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders })
  }

  try {
    // Gemini APIキーの取得（Supabase Edge Function の環境変数から）
    const apiKey = Deno.env.get('GEMINI_API_KEY')
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: 'GEMINI_API_KEY environment variable is not set' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // リクエストボディの解析 (Base64直接送信 または imageUrls)
    const { images, imageUrls, masterItems } = await req.json()

    let validImages: { mimeType: string; data: string }[] = []

    if (images && Array.isArray(images) && images.length > 0) {
      if (images.length > MAX_IMAGE_URLS) {
        return new Response(
          JSON.stringify({ error: `画像は最大${MAX_IMAGE_URLS}枚までです（${images.length}枚指定されました）` }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }
      validImages = images
        .filter((img: any) => img && typeof img.data === 'string' && img.data.length > 0)
        .map((img: any) => ({
          mimeType: typeof img.mimeType === 'string' ? img.mimeType : 'image/jpeg',
          data: img.data,
        }))
    } else if (imageUrls && Array.isArray(imageUrls) && imageUrls.length > 0) {
      // 画像URL数の制限チェック
      if (imageUrls.length > MAX_IMAGE_URLS) {
        return new Response(
          JSON.stringify({ error: `画像は最大${MAX_IMAGE_URLS}枚までです（${imageUrls.length}枚指定されました）` }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }

      // 画像データの取得（並列処理）
      const imageResults = await Promise.all(
        imageUrls.map((url: string) => fetchImageAsBase64(url))
      )
      validImages = imageResults.filter((img): img is { mimeType: string; data: string } => img !== null)
    } else {
      return new Response(
        JSON.stringify({ error: '画像データ(images または imageUrls)が必要です' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (validImages.length === 0) {
      return new Response(
        JSON.stringify({ error: '画像データの取得・解析に失敗しました。画像が有効であることを確認してください。' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 単価マスタのテキスト生成（全角「㎏」は「kg」に正規化）
    const masterListText = masterItems && masterItems.length > 0
      ? masterItems.map((m: any) => {
          const normUnit = (m.unit || '点').replace(/㎏/g, 'kg')
          const volumeInfo = normUnit === 'kg'
            ? '重量制品目'
            : `推定体積:${m.volume ?? 0.5}m3`
          return `- ${m.name} [カテゴリ:${m.category}] (単位:${normUnit}, 参考単価:¥${m.price}, ${volumeInfo})`
        }).join('\n')
      : `- 大型冷蔵庫・冷蔵庫 [カテゴリ:４家電] (単位:台, 参考単価:¥9100, 推定体積:1.2m3)
- 洗濯機 [カテゴリ:４家電] (単位:台, 参考単価:¥7100, 推定体積:0.8m3)
- テレビ [カテゴリ:４家電] (単位:台, 参考単価:¥7100, 推定体積:0.4m3)
- エアコン [カテゴリ:４家電] (単位:台, 参考単価:¥5500, 推定体積:0.5m3)
- ソファー（大） [カテゴリ:その他自社処理] (単位:台, 参考単価:¥2500, 推定体積:1.5m3)
- スプリングマット [カテゴリ:その他自社処理] (単位:台, 参考単価:¥3700, 推定体積:1.8m3)
- 木くず [カテゴリ:その他自社処理] (単位:kg, 参考単価:¥40, 重量制品目)
- 可燃性粗大ごみ [カテゴリ:その他自社処理] (単位:kg, 参考単価:¥45, 重量制品目)
- 雑ゴミ（可燃物など） [カテゴリ:その他自社処理] (単位:kg, 参考単価:¥45, 重量制品目)
- プラスチック類 [カテゴリ:その他自社処理] (単位:kg, 参考単価:¥85, 重量制品目)`

    const prompt = `
あなたは不用品回収・遺品整理・ゴミ屋敷清掃の超高精度・プロ査定AIです。
提供された計${validImages.length}枚の現場写真を隅々まで注意深く確認・解析し、写真に写っている不用品・回収対象品目を正確に特定してください。

【最重要原則：点数制と重量制（kg単価）の厳格な区分】
当社の回収品目には「1点・1台あたりの固定単価品目」と「1kgあたりの重量単価品目」の2種類が存在します。絶対に混同しないでください。

1. **特定個別品目（家電・家具・仏具・遺品整理品目など）の査定ルール【最重要】**
   - **社内マスタに完全一致する名称がない場合でも、写真に明確に確認できる独立した家具・家電・特別品目は絶対に省略せず、また「雑ゴミ」や「可燃粗大ごみ」にまとめずに個別品目として出力してください。**
     * 遺品整理・家財処分で頻出する独立品目の例：
       - 仏壇（大型仏壇・小型仏壇、単位: 本 または 基、参考単価目安: ¥15,000〜¥30,000）
       - 小型家電（電子レンジ、炊飯器、トースター、扇風機、ヒーター等、単位: 台、参考単価目安: ¥1,000〜¥2,000）
       - 座卓・ローテーブル・ちゃぶ台・机（単位: 台、参考単価目安: ¥1,500〜¥3,000）
       - タンス・チェスト・食器棚・収納棚（単位: 点、参考単価目安: ¥3,000〜¥6,000）
       - エアコン（室内機・壁掛けエアコン、単位: 台。壁面上部にあっても見落とさず確実に抽出してください）
       - 洗濯機、冷蔵庫、テレビ（単位: 台。奥の部屋や通路に一部写っている場合も見落とさないこと）
   - マスタに一致する品目がある場合はその名称・単価を採用し、マスタにない独立品目は適切な品目名と適正参考単価を設定してください。

2. **重量制品目（木くず、可燃性粗大ごみ、雑ゴミ、プラスチック類、陶器くず、金属くず等）の査定ルール**
   - **単位は必ず「kg」** としてください。「点」や「個」にしてはいけません。
   - **写真の堆積状況・山積みの規模から、概算の総重量(kg)を推定して "quantity" に数値（例: 50, 100, 200 等）として出力** してください。
     * 目安：ゴミ袋数個分＝約10〜30kg、軽トラ荷台の半分程度の山＝約100〜200kg、山積みの廃木材・角材＝約80〜250kg
   - "unitPrice" にはマスタの1kgあたり単価（木くず: 40円/kg、可燃性粗大ごみ: 45円/kg等）を設定してください。
   - "volume" にはその推定重量全体の概算体積m3（木くず・粗大ゴミの比重目安: 約0.15〜0.25t/m3、100kgなら約0.5m3）を設定してください。
   - ※注意：雑ゴミや可燃粗大ごみ(kg)として算定するのは、あくまで「袋詰めされたゴミ、散乱した書類・書籍・衣類・生活小物などの不定形なゴミの山・散乱物」に限ります。家具や家電を雑ゴミの中に埋没・集約させないでください。

3. **【最重要：写真の隅々までの完全確認・見落とし防止】**
   - 室内の床面だけでなく、壁面上部（エアコン、照明器具等）、卓上・家具の上（電子レンジ等の小型家電、仏具等）、奥の部屋や通路に見える物品（洗濯機等）まで視野を広く持って隈なく確認してください。

4. **【最重要：複数部屋・エリアの認識と重複制御（過剰な品目消去の防止）】**
   - 計${validImages.length}枚の写真は、同一の部屋だけでなく、**和室・洋室・台所・廊下・玄関・庭など異なる部屋やエリアの写真**が含まれています。
   - 【重複として統合すべきもの】：同一の部屋・同一の物品（例: 同じ仏壇、同じ冷蔵庫、同じ木くずの山）が別アングルから写っている場合は、写真ごとに二重計上せず1つに統合してください。
   - 【独立して計上すべきもの（絶対に重複扱いしないこと）】：**明らかに異なる部屋や場所にある家具・家電・物品（例: 和室の座卓と台所のテーブル、別々の部屋にあるタンスやベッド、各部屋のエアコン、各部屋のゴミ袋など）は絶対に重複とみなさず、それぞれ独立して計上**してください。

5. **【最重要：大量写真における個別品目の見落とし・大括り化の防止】**
   - 写真枚数が多くなった場合でも、大雑把に「雑ゴミ」や「粗大ごみ」にまとめず、各写真（1枚目から${validImages.length}枚目まで）に写っている独立した特定品目を1つ1つ丁寧に拾い上げてリスト化してください。

6. **【最重要：再現性のある客観的算定】**
   - 推測で数値を大きく変動させず、写真の占有面積・容積（畳数・高さ・ゴミ袋相当数）に基づき、同じ写真群からは常に一貫した安定的な推定値を算出してください。

【社内回収品目・単価マスタリスト】
${masterListText}

【出力フォーマット】
JSON配列(JSON Array)のみを出力してください。マークダウンのコードブロックは使わず、純粋なJSONのみ出力してください。

[
  {
    "name": "品目名 (社内マスタにあるものはその名称、マスタにない独立品目は適切な品目名。例: 仏壇, 電子レンジ, 座卓, エアコン, 大型冷蔵庫, 木くず など)",
    "quantity": 数量または推定重量kg(数値。kg品目の場合は推定kg数、家電家具等は点数・台数),
    "unit": "単位 (重量制は 'kg'、家電・卓は '台'、家具・収納は '点'、仏壇は '本' または '基')",
    "volume": 概算体積m3(数値, 例: 0.5),
    "unitPrice": 1単位あたりの単価円(数値, マスタにあるものはマスタ単価、マスタにない特定品目は一般的な適正参考単価),
    "reason": "AI判定の根拠・メモ (例: 奥の中央に配置された大型の仏壇1基を確認)"
  }
]
`

    // Gemini API リクエストの構築（画像データを含む）
    const parts: any[] = [{ text: prompt }]

    // 画像をinlineData形式で追加
    for (const img of validImages) {
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.data,
        },
      })
    }

    // 単一モデルの呼び出し共通ヘルパー（タイムアウト付きでハング・546を防止）
    const MODEL_TIMEOUT_MS = 25000
    const tryGenerateWithModel = async (model: string): Promise<{ text: string; error: string }> => {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS)
      try {
        console.log(`Geminiモデル [${model}] で解析を試行中...`)
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.1,
            },
          }),
        })

        if (res.ok) {
          const resJson = await res.json()
          const candidateParts = resJson.candidates?.[0]?.content?.parts
          let extracted = ''
          if (Array.isArray(candidateParts)) {
            // 思考モデルの thought パートを除外して回答テキストを取得
            const answerPart = candidateParts.find(
              (p: any) => typeof p?.text === 'string' && p.text.trim().length > 0 && !p.thought
            )
            extracted = answerPart?.text || ''
          }
          if (extracted) {
            console.log(`モデル [${model}] での解析に成功しました`)
            return { text: extracted, error: '' }
          }
          return { text: '', error: 'AIから有効な応答テキストが返されませんでした' }
        }

        const errJson = await res.json().catch(() => ({}))
        const errMsg = errJson?.error?.message || `HTTP ${res.status}`
        console.warn(`モデル [${model}] 失敗 (${res.status}): ${errMsg}`)
        return { text: '', error: errMsg }
      } catch (callErr: any) {
        const isTimeout = callErr?.name === 'AbortError'
        const errMsg = isTimeout ? `タイムアウト (${MODEL_TIMEOUT_MS / 1000}秒)` : (callErr.message || String(callErr))
        console.warn(`モデル [${model}] 例外: ${errMsg}`)
        return { text: '', error: errMsg }
      } finally {
        clearTimeout(timeoutId)
      }
    }

    // 静的候補が全滅した際に利用可能な最新Flashモデルを自動検出するフォールバック
    const discoverFallbackFlashModels = async (triedModels: Set<string>): Promise<string[]> => {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 8000)
      try {
        const listRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, {
          signal: controller.signal,
        })
        if (!listRes.ok) return []
        const listJson = await listRes.json()
        const models: any[] = Array.isArray(listJson?.models) ? listJson.models : []
        return models
          .filter((m) => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
          .map((m) => String(m?.name || '').replace(/^models\//, ''))
          .filter(
            (id) =>
              id.includes('flash') &&
              !triedModels.has(id) &&
              !/tts|audio|embedding|image|live|computer-use|robotics|exp/i.test(id)
          )
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
          .slice(0, 3)
      } catch (e) {
        console.warn('利用可能モデル一覧の自動取得に失敗:', e)
        return []
      } finally {
        clearTimeout(timeoutId)
      }
    }

    // 利用可能なモデル候補（高速・安定な gemini-3.5-flash-lite を最優先、高負荷503や障害時に自動フォールバック）
    const candidateModels = [
      'gemini-3.5-flash-lite',
      'gemini-flash-latest',
      'gemini-3.8-flash',
    ]

    let textOutput = ''
    let modelUsed = ''
    let lastError = ''
    const triedModels = new Set<string>()

    for (const model of candidateModels) {
      triedModels.add(model)
      const attempt = await tryGenerateWithModel(model)
      if (attempt.text) {
        textOutput = attempt.text
        modelUsed = model
        break
      }
      lastError = attempt.error
    }

    // 全静的候補が失敗した場合、利用可能なFlashモデルを動的取得して再試行
    if (!textOutput) {
      const dynamicModels = await discoverFallbackFlashModels(triedModels)
      if (dynamicModels.length > 0) {
        console.log(`動的検出モデルへフォールバック試行: ${dynamicModels.join(', ')}`)
        for (const model of dynamicModels) {
          const attempt = await tryGenerateWithModel(model)
          if (attempt.text) {
            textOutput = attempt.text
            modelUsed = model
            break
          }
          lastError = attempt.error
        }
      }
    }

    if (!textOutput) {
      console.error('全モデルでのGemini解析に失敗:', lastError)
      const isModelRetired = /no longer available|not found/i.test(lastError)
      const userFriendlyError = isModelRetired
        ? `AIモデルの更新が必要です。(${lastError})`
        : `AI解析サーバーが現在混み合っています。(${lastError})。少し時間をおいて再度お試しください。`
      return new Response(
        JSON.stringify({
          error: userFriendlyError,
          items: []
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // JSONパース（コードブロックの除去を含む安全なパース）
    const cleanJson = textOutput
      .replace(/```json\s*/g, '')
      .replace(/```\s*/g, '')
      .trim()

    let parsed: any
    try {
      parsed = JSON.parse(cleanJson)
    } catch (parseErr) {
      console.error('Gemini API レスポンスの JSON パースに失敗:', cleanJson.substring(0, 500))
      return new Response(
        JSON.stringify({
          error: 'AI解析結果のパースに失敗しました。再度お試しください。',
          items: [],
          rawOutput: cleanJson.substring(0, 200),
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // レスポンスの配列化と要素スキーマ検証
    let rawItems: any[] = []
    if (Array.isArray(parsed)) {
      rawItems = parsed
    } else if (parsed && typeof parsed === 'object') {
      rawItems = [parsed]
    }

    const items = rawItems
      .filter((item: any) => item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim().length > 0)
      .map((item: any) => {
        const qtyNum = Number(item.quantity)
        const volNum = Number(item.volume)
        const priceNum = Number(item.unitPrice)
        const unitStr = typeof item.unit === 'string' && item.unit.trim() ? item.unit.trim().replace(/㎏/g, 'kg') : '点'
        const reasonStr = typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim() : 'AI画像解析により特定'

        return {
          name: item.name.trim(),
          quantity: Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : 1,
          unit: unitStr,
          volume: Number.isFinite(volNum) && volNum >= 0 ? volNum : 0,
          unitPrice: Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : 0,
          reason: reasonStr,
        }
      })

    return new Response(JSON.stringify({ items, modelUsed }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message || 'Internal Edge Function Error', items: [] }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
