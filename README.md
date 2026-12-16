# MergeTactics.gg — App Temporada 12

Aplicação web estática para planejamento de composições, consulta de sinergias e recomendação tática da **Temporada 12** de Merge Tactics, organizada de forma modular com **HTML, CSS e ES Modules puros** (sem frameworks, bundlers ou etapa de build).

---

## Visão Geral

O aplicativo reúne dados da **Temporada 12**:
- **29 tropas**
- **11 Líderes**
- **20 Modificadores**
- **24 Equipamentos/Emblemas**

A interface é dividida em **3 abas principais**:

1. **`Builder` (Builder & Otimizador)**  
   Montagem interativa da equipe com seleção de **Líder**, **Modificador**, tropas, equipamentos/emblemas, análise de sinergias ativas, bônus de características e otimização de slots.
2. **`Matriz` (Matriz Oficial — Temporada 12)**  
   Visualização em matriz das tropas por custo/características e filtros rápidos para consulta das combinações da Temporada 12.
3. **`Recom.` (Recomendador de Comps)**  
   Busca e recomendação de composições com suporte a sincronização de Líder, Modificador e Emblemas do `Builder`, filtros de busca e modo compacto.

---

## Estrutura de Pastas e Arquivos

```text
.
├── index.html
├── README.md
├── css/
│   ├── base.css
│   ├── layout.css
│   ├── components.css
│   ├── refinements.css
│   └── tabs/
│       ├── builder.css
│       ├── matrix.css
│       └── recommender.css
└── js/
    ├── data.js
    ├── state.js
    ├── utils.js
    ├── picker.js
    ├── main.js
    └── tabs/
        ├── builder.js
        ├── matrix.js
        └── recommender.js
```

### Descrição dos módulos

- `index.html`: Ponto de entrada da aplicação, estrutura das abas, modais/pickers e carregamento dos estilos e de `js/main.js` via `<script type="module">`.
- `css/base.css`: Reset, variáveis de tema, tipografia e estilos base.
- `css/layout.css`: Estrutura geral do app, cabeçalho, containers e navegação entre abas.
- `css/components.css`: Componentes reutilizáveis (botões, cards, badges, modais/pickers, controles).
- `css/refinements.css`: Ajustes visuais, responsividade e refinamentos gerais.
- `css/tabs/builder.css`: Estilos específicos da aba `Builder`.
- `css/tabs/matrix.css`: Estilos específicos da aba `Matriz`.
- `css/tabs/recommender.css`: Estilos específicos da aba `Recom.` (incluindo o modo compacto).
- `js/data.js`: Base de dados estática da Temporada 12 (29 tropas, 11 Líderes, 20 Modificadores e 24 Equipamentos/Emblemas).
- `js/state.js`: Estado global da aplicação e persistência local (`localStorage`).
- `js/utils.js`: Funções utilitárias compartilhadas (cálculos de sinergia, formatação e helpers de DOM).
- `js/picker.js`: Lógica dos seletores/modais compartilhados (tropas, Líderes, Modificadores e Equipamentos/Emblemas).
- `js/main.js`: Inicialização do app, navegação entre abas e integração entre os módulos.
- `js/tabs/builder.js`: Lógica e renderização da aba `Builder`.
- `js/tabs/matrix.js`: Lógica e renderização da aba `Matriz`.
- `js/tabs/recommender.js`: Lógica, busca, sincronização e renderização da aba `Recom.`.

---

## Como Executar Localmente

> **Aviso importante:** Este projeto utiliza **ES Modules nativos** (`<script type="module" src="./js/main.js">`).  
> Por política de segurança **CORS** dos navegadores, arquivos carregados diretamente pelo protocolo `file://` (abrindo o `index.html` com duplo clique) **não executam módulos ES** e exibem erros de carregamento no console.

Para executar localmente, sirva a pasta raiz do projeto com qualquer servidor HTTP local:

### Opção 1 — Python 3
```bash
python3 -m http.server 8080
```
Depois, acesse `http://localhost:8080` no navegador.

### Opção 2 — Node.js (`serve`)
```bash
npx serve
```
Depois, acesse o endereço exibido no terminal (por padrão `http://localhost:3000`).

---

## Deploy no GitHub Pages

Como o projeto não possui etapa de build e utiliza apenas caminhos relativos, ele pode ser publicado diretamente no GitHub Pages em `https://candido1994.github.io/merge_tactics/`:

1. Garanta que o arquivo `index.html` e as pastas `css/` e `js/` estejam na **raiz** do repositório e enviados para a branch `main`.
2. No GitHub, acesse o repositório e abra **Settings** (Configurações).
3. No menu lateral esquerdo, clique em **Pages**.
4. Em **Build and deployment → Source**, selecione **Deploy from a branch**.
5. Em **Branch**, escolha `main` e a pasta `/ (root)`, depois clique em **Save**.
6. Aguarde a publicação ser concluída e acesse:  
   `https://candido1994.github.io/merge_tactics/`
