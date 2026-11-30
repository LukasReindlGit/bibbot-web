import sanitizeHtml from 'sanitize-html'

export const clean = (html: string) =>
  sanitizeHtml(html, {
    allowedTags: ['p', 'em', 'strong', 'b', 'i', 'br', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'a'],
    allowedAttributes: { a: ['href', 'rel', 'target'] },
    allowedSchemes: ['http', 'https'],
    transformTags: { a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer', target: '_blank' }) },
  })
