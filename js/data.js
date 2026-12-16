/* =========================================================
   1. OFFICIAL SEASON 12 DATA (DEC 2026 UPDATE)
========================================================= */
export const ORIGINS = [
  {
    id: "cla", name: "Clã", icon: "🪓", color: "#38bdf8",
    desc: "Abaixo de 50% de HP: tropas do Clã recuperam vida e ganham Velocidade de Ataque bônus por 3s (1x/rodada)."
  },
  {
    id: "nobre", name: "Nobre", icon: "👑", color: "#facc15",
    desc: "Tropas Nobres causam dano bônus e recebem dano reduzido durante o combate."
  },
  {
    id: "goblin", name: "Goblin", icon: "👺", color: "#4ade80",
    desc: "Após alguns acertos, gera Elixir (buff S12: chance/dano crítico e Goblins extras em 4 e 6)."
  },
  {
    id: "mortovivo", name: "Morto-vivo", icon: "💀", color: "#99f6e4",
    desc: "Cada unidade derrotada aumenta HP e dano dos Mortos-vivos pelo resto da partida (escala ajustada na S12)."
  },
  {
    id: "selva", name: "Selva", icon: "🌲", color: "#22c55e",
    desc: "Ganham Velocidade de Ataque bônus. A cada poucos segundos, o aliado da Selva com menor HP fica invisível por 2s."
  },
  {
    id: "as", name: "Ás", icon: "♠️", color: "#c084fc",
    desc: "Início do Combate: Ás ganham dano bônus e roubo de vida (10%/20%/50%). O aliado mais forte vira Capitão com bônus triplicado!"
  }
];

export const CLASSES = [
  {
    id: "guerreiro", name: "Guerreiro", icon: "⚔️", color: "#f87171",
    desc: "Guerreiros ganham bônus de Velocidade de Ataque e Movimento 5s após o início do combate."
  },
  {
    id: "tanque", name: "Tanque", icon: "🛡️", color: "#fbbf24",
    desc: "Tanques ganham um escudo inicial e ficam imunes a efeitos de controle até o escudo quebrar."
  },
  {
    id: "atirador", name: "Atirador", icon: "🎯", color: "#2dd4bf",
    desc: "Atiradores acumulam Velocidade de Ataque bônus a cada ataque básico (até 10 acúmulos)."
  },
  {
    id: "celebridade", name: "Celebridade", icon: "⭐", color: "#60a5fa",
    desc: "Início do Combate: barra de habilidade começa parcialmente cheia e têm 50% de chance de conjurar novamente."
  },
  {
    id: "algoz", name: "Algoz", icon: "🗡️", color: "#fb7185",
    desc: "Início do Combate: saltam para a retaguarda inimiga. Derrotar uma tropa concede Velocidade de Ataque por 3s (50%/100%/200%)."
  },
  {
    id: "detonador", name: "Detonador", icon: "💥", color: "#fb923c",
    desc: "Detonadores ganham +1 de Alcance e causam dano extra proporcional à distância até o alvo."
  }
];

export const TRAIT_MAP = {};
[...ORIGINS, ...CLASSES].forEach(t => { TRAIT_MAP[t.id] = t; });

export const TROOPS = [
  // Row 1: Clã
  { id: "valquiria",         name: "Valquíria",           short: "Valq",   origin: "cla",       cls: "guerreiro",   icon: "🪓", color: "#ea580c", mission: false, pref: "front" },
  { id: "gigante",           name: "Gigante",             short: "Gigant", origin: "cla",       cls: "tanque",      icon: "🧔", color: "#b45309", mission: false, pref: "front" },
  { id: "arqueiras",         name: "Arqueiras",           short: "Arq",    origin: "cla",       cls: "atirador",    icon: "🏹", color: "#ec4899", mission: false, pref: "back"  },
  { id: "rainha_arqueira",   name: "Rainha Arqueira",     short: "Rainha", origin: "cla",       cls: "celebridade", icon: "👸", color: "#9333ea", mission: false, pref: "back"  },
  { id: "barbaro",           name: "Bárbaro",             short: "Bárb",   origin: "cla",       cls: "algoz",       icon: "😠", color: "#ca8a04", mission: true,  pref: "front" },

  // Row 2: Nobre
  { id: "cavaleiro_dourado", name: "Cavaleiro Dourado",   short: "Cav.D",  origin: "nobre",     cls: "guerreiro",   icon: "✨", color: "#eab308", mission: false, pref: "front" },
  { id: "cavaleiro",         name: "Cavaleiro",           short: "Caval",  origin: "nobre",     cls: "tanque",      icon: "🛡️", color: "#2563eb", mission: false, pref: "front" },
  { id: "mosqueteira",       name: "Mosqueteira",         short: "Mosq",   origin: "nobre",     cls: "atirador",    icon: "🔫", color: "#7c3aed", mission: false, pref: "back"  },
  { id: "gigante_real",      name: "Gigante Real",        short: "Gig.R",  origin: "nobre",     cls: "celebridade", icon: "💣", color: "#d97706", mission: true,  pref: "back"  },
  { id: "princesa",          name: "Princesa",            short: "Princ",  origin: "nobre",     cls: "detonador",   icon: "🔥", color: "#db2777", mission: false, pref: "back"  },

  // Row 3: Goblin
  { id: "goblin_demolidor",  name: "Goblin Demolidor",    short: "G.Demo", origin: "goblin",    cls: "guerreiro",   icon: "💣", color: "#15803d", mission: true,  pref: "front" },
  { id: "goblin_dardo",      name: "Goblin com Dardo",    short: "G.Dard", origin: "goblin",    cls: "atirador",    icon: "🎋", color: "#16a34a", mission: false, pref: "back"  },
  { id: "maquina_goblin",    name: "Máquina Goblin",      short: "Máq.G",  origin: "goblin",    cls: "celebridade", icon: "🤖", color: "#059669", mission: false, pref: "front" },
  { id: "goblin",            name: "Goblin",              short: "Goblin", origin: "goblin",    cls: "algoz",       icon: "🗡️", color: "#22c55e", mission: false, pref: "front" },
  { id: "goblins_lanceiros", name: "Goblins Lanceiros",   short: "G.Lanc", origin: "goblin",    cls: "detonador",   icon: "🔱", color: "#10b981", mission: false, pref: "back"  },

  // Row 4: Morto-vivo
  { id: "rei_esqueleto",     name: "Rei Esqueleto",       short: "Rei E.", origin: "mortovivo", cls: "guerreiro",   icon: "👑", color: "#0d9488", mission: false, pref: "front" },
  { id: "esqueleto_gigante", name: "Esqueleto Gigante",   short: "Esq.G",  origin: "mortovivo", cls: "tanque",      icon: "☠️", color: "#475569", mission: true,  pref: "front" },
  { id: "bruxa",             name: "Bruxa",               short: "Bruxa",  origin: "mortovivo", cls: "celebridade", icon: "🧙", color: "#7e22ce", mission: false, pref: "back"  },
  { id: "fantasma_real",     name: "Fantasma Real",       short: "Fant.",  origin: "mortovivo", cls: "algoz",       icon: "👻", color: "#0891b2", mission: false, pref: "front" },
  { id: "bombardeiro",       name: "Bombardeiro",         short: "Bomba",  origin: "mortovivo", cls: "detonador",   icon: "🧨", color: "#0f766e", mission: false, pref: "back"  },

  // Row 5: Selva
  { id: "cacador",           name: "Caçador",             short: "Caçad",  origin: "selva",     cls: "tanque",      icon: "🧢", color: "#b91c1c", mission: false, pref: "front" },
  { id: "arqueiro_magico",   name: "Arqueiro Mágico",     short: "Arq.M",  origin: "selva",     cls: "atirador",    icon: "⚡", color: "#0284c7", mission: false, pref: "back"  },
  { id: "bandida",           name: "Bandida",             short: "Bandi",  origin: "selva",     cls: "algoz",       icon: "🥷", color: "#166534", mission: false, pref: "front" },
  { id: "pirotecnica",       name: "Pirotécnica",         short: "Piro",   origin: "selva",     cls: "detonador",   icon: "🎆", color: "#e11d48", mission: false, pref: "back"  },

  // Row 6: Ás
  { id: "principe_trevas",   name: "Príncipe das Trevas", short: "Pr.Tr",  origin: "as",        cls: "guerreiro",   icon: "🪖", color: "#4f46e5", mission: false, pref: "front" },
  { id: "megacavaleiro",     name: "Megacavaleiro",       short: "MegaK",  origin: "as",        cls: "tanque",      icon: "🦾", color: "#312e81", mission: false, pref: "front" },
  { id: "pekka",             name: "P.E.K.K.A",           short: "PEKKA",  origin: "as",        cls: "celebridade", icon: "⚔️", color: "#6d28d9", mission: false, pref: "front" },
  { id: "mini_pekka",        name: "Mini P.E.K.K.A",      short: "M.PEK",  origin: "as",        cls: "algoz",       icon: "🥞", color: "#1d4ed8", mission: false, pref: "front" },
  { id: "executor",          name: "Executor",            short: "Exec",   origin: "as",        cls: "detonador",   icon: "🪓", color: "#581c87", mission: true,  pref: "back"  }
];

export const TROOP_MAP = {};
TROOPS.forEach(t => { TROOP_MAP[t.id] = t; });

/* ---------- RULERS (11 LÍDERES) ---------- */
export const RULERS = [
  {
    id: "rei_barbaro", name: "Rei Bárbaro", icon: "👑", color: "#d97706",
    badge: "NOVO S12", badgeType: "new",
    abilityName: "Fúria Mobilizadora",
    abilityDesc: "Quanto mais HP perde, mais furioso fica: aumenta Velocidade de Ataque e Movimento das tropas (acumula a cada rodada perdida). Contribui +1 para Clã!",
    traitBonus: "cla", teamSizeDelta: 0,
    bonusLabel: "+1 Clã • Fúria por HP"
  },
  {
    id: "imperatriz_espiritual", name: "Imperatriz Espiritual", icon: "🔮", color: "#0284c7",
    badge: "AJUSTE S12", badgeType: "chg",
    abilityName: "Previsão de Fusão",
    abilityDesc: "Concede +1 de Elixir a cada fusão (Nerf S12: limitado ao máximo de 5 Elixir bônus por rodada).",
    traitBonus: null, teamSizeDelta: 0,
    bonusLabel: "+1 Elixir/fusão (máx 5)"
  },
  {
    id: "dragao_elixir", name: "Dragão de Elixir", icon: "🐉", color: "#7c3aed",
    badge: "AJUSTE S12", badgeType: "chg",
    abilityName: "Fonte Infinita",
    abilityDesc: "Ganha +1 de Elixir por rodada e +1 de Tamanho Máximo da Equipe.",
    traitBonus: null, teamSizeDelta: 1,
    bonusLabel: "+1 Equipe • +1 Elixir/rod."
  },
  {
    id: "rainha_tumba", name: "Rainha da Tumba", icon: "🪦", color: "#0f766e",
    badge: "AJUSTE S12", badgeType: "chg",
    abilityName: "Ressurreição Real",
    abilityDesc: "Invoca uma Lápide no combate (S12: agora pode ser movida na Fase de Posicionamento!). Ao ser destruída, ela entra na luta. Conta como +1 Morto-vivo!",
    traitBonus: "mortovivo", teamSizeDelta: 0,
    bonusLabel: "+1 Morto-vivo • Lápide móvel"
  },
  {
    id: "rainha_goblin", name: "Rainha Goblin", icon: "💚", color: "#15803d",
    badge: "", badgeType: "",
    abilityName: "Sorriso Verdejante",
    abilityDesc: "Entra no atributo Goblin (+1 Goblin). Derrotar uma tropa inimiga tem 33% de chance de gerar um Goblin.",
    traitBonus: "goblin", teamSizeDelta: 0,
    bonusLabel: "+1 Goblin • 33% drop"
  },
  {
    id: "rei_real", name: "Rei Real", icon: "🦁", color: "#2563eb",
    badge: "AJUSTE S12", badgeType: "chg",
    abilityName: "Comissão Real",
    abilityDesc: "Perder uma rodada concede +4 a +8 de Elixir bônus aleatório para acelerar sua economia.",
    traitBonus: null, teamSizeDelta: 0,
    bonusLabel: "+4~8 Elixir na derrota"
  },
  {
    id: "duquesa_adagas", name: "Duquesa das Adagas", icon: "🗡️", color: "#be123c",
    badge: "", badgeType: "",
    abilityName: "Doação de Adaga",
    abilityDesc: "Fornece uma Adaga exclusiva para equipar em qualquer tropa e explodir alvos rapidamente.",
    traitBonus: null, teamSizeDelta: 0,
    bonusLabel: "Adaga equipável grátis"
  },
  {
    id: "grande_guardiao", name: "Grande Guardião", icon: "🪄", color: "#4338ca",
    badge: "", badgeType: "",
    abilityName: "Patrocinador de Escudo",
    abilityDesc: "Aos 5s e 15s, dá um Escudo aleatório ao aliado com menor % de HP (impacta raio de 2 casas ao quebrar).",
    traitBonus: null, teamSizeDelta: 0,
    bonusLabel: "Escudos aos 5s e 15s"
  },
  {
    id: "sabio_eco", name: "Sábio do Eco", icon: "🌀", color: "#0891b2",
    badge: "", badgeType: "",
    abilityName: "Clone Fulminante",
    abilityDesc: "1x/rodada, o Eco carrega e nocauteia o alvo e inimigos próximos antes de sumir. Evolui ao nocautear 2/4/8 inimigos.",
    traitBonus: null, teamSizeDelta: 0,
    bonusLabel: "Clone nocauteador"
  },
  {
    id: "maquina_batalha", name: "Máquina de Batalha", icon: "🏗️", color: "#b45309",
    badge: "", badgeType: "",
    abilityName: "Mestre Construtor",
    abilityDesc: "Traz 1 construção aleatória (1★/2★/3★/4★) nas rodadas 1/3/5/8, mas reduz em -1 o Tamanho Máx. da Equipe.",
    traitBonus: null, teamSizeDelta: -1,
    bonusLabel: "Construções • -1 Equipe"
  },
  {
    id: "ronin", name: "Ronin", icon: "⚔️", color: "#991b1b",
    badge: "", badgeType: "",
    abilityName: "Gume Duplo",
    abilityDesc: "Escolha uma casa antes do combate: quando um inimigo pisar nela, dispara corte em X com dano dobrado no centro.",
    traitBonus: null, teamSizeDelta: 0,
    bonusLabel: "Armadilha corte em X"
  }
];

export const RULER_MAP = {};
RULERS.forEach(r => { RULER_MAP[r.id] = r; });

/* ---------- MODIFIERS (20 OFICIAIS DA TEMPORADA 12) ---------- */
export const MODIFIERS = [
  // Bronze
  { id: "merge_training",     name: "Treino de Fusão",        en: "Merge Training",     league: "Bronze I",   tier: "bronze",   icon: "🔁", desc: "Foco em fusões rápidas de estrelas para fortalecer a equipe desde o início." },
  { id: "trait_training",     name: "Treino de Atributos",    en: "Trait Training",     league: "Bronze I",   tier: "bronze",   icon: "✨", desc: "Facilita ativar sinergias de 2 e 4 peças mais cedo na partida." },
  { id: "trade_training",     name: "Treino de Troca",        en: "Trade Training",     league: "Bronze II",  tier: "bronze",   icon: "🔄", desc: "Incentiva rotacionar e trocar tropas na loja para encontrar upgrades." },
  { id: "equipment_training", name: "Treino de Equipamento",  en: "Equipment Training", league: "Bronze II",  tier: "bronze",   icon: "🛡️", desc: "Introduz equipamentos extras para potencializar seus carries principais." },
  { id: "tile_training",      name: "Treino de Casa",         en: "Tile Training",      league: "Bronze III", tier: "bronze",   icon: "⬡",  desc: "Casas especiais no tabuleiro concedem bônus para quem for posicionado nelas." },
  { id: "building_training",  name: "Treino de Construção",   en: "Building Training",  league: "Bronze III", tier: "bronze",   icon: "🏰", desc: "Construções entram em campo para dar suporte defensivo ou ofensivo." },

  // Prata
  { id: "pandoras_bench",     name: "Banco de Pandora",       en: "Pandora's Bench",    league: "Prata I",    tier: "prata",    icon: "🎁", desc: "A cada rodada, a tropa no slot mais à direita do banco se transforma em outra tropa aleatória." },
  { id: "last_stand",         name: "Última Resistência",     en: "Last Stand",         league: "Prata I",    tier: "prata",    icon: "🔥", desc: "Sobrevivência extrema quando o HP do Líder chega a níveis críticos." },
  { id: "orb_galore",         name: "Chuva de Orbes",         en: "Orb Galore",         league: "Prata II",   tier: "prata",    icon: "🔮", desc: "Começa com 1 Orbe. Sempre que um jogador é eliminado, os sobreviventes recebem recompensas extras." },
  { id: "first_free",         name: "Primeira Grátis",        en: "First Free",         league: "Prata II",   tier: "prata",    icon: "🎟️", desc: "A primeira ação/compra de loja da rodada tem custo zerado para acelerar economia." },
  { id: "monster_drink",      name: "Bebida Monstro",         en: "Monster Drink",      league: "Prata III",  tier: "prata",    icon: "🧪", desc: "Impulsiona atributos de combate (velocidade/tamanho/poder) deixando as lutas mais explosivas." },
  { id: "smart_trade",        name: "Troca Inteligente",      en: "Smart Trade",        league: "Prata III",  tier: "prata",    icon: "🧠", desc: "Favorece trocas inteligentes no banco e loja alinhadas às suas sinergias atuais." },

  // Ouro
  { id: "trait_dummy",        name: "Boneco de Atributo",     en: "Trait Dummy",        league: "Ouro I",     tier: "ouro",     icon: "🪆", desc: "Você recebe um Boneco com 2 atributos aleatórios que conta para suas sinergias." },
  { id: "trait_gift",         name: "Presente de Atributo",   en: "Trait Gift",         league: "Ouro I",     tier: "ouro",     icon: "🎀", desc: "Concede bônus ou Emblema de Atributo para desbloquear combinações raras." },
  { id: "first_choice",       name: "Primeira Escolha",       en: "First Choice",       league: "Ouro II",    tier: "ouro",     icon: "🥇", desc: "Prioridade estratégica na escolha de tropas/recompensas da partida." },
  { id: "youre_mine",         name: "Você é Meu",             en: "You're Mine",        league: "Ouro II",    tier: "ouro",     icon: "🎯", desc: "Derrotar tropas marcadas do oponente rende recompensas extras durante a partida." },
  { id: "mystery_shop",       name: "Loja Misteriosa",        en: "Mystery Shop",       league: "Ouro III",   tier: "ouro",     icon: "❓", desc: "Ofertas surpresa na loja com chances alteradas de raridade e oportunidades inesperadas." },
  { id: "cursed_tile",        name: "Casa Amaldiçoada",       en: "Cursed Tile",        league: "Ouro III",   tier: "ouro",     icon: "☠️", desc: "Uma casa amaldiçoada no tabuleiro aplica penalidade/efeito especial a quem ocupar ou pisar nela." },

  // Diamante
  { id: "invisibility_tile",  name: "Casa de Invisibilidade", en: "Invisibility Tile",  league: "Diamante",   tier: "diamante", icon: "👁️", desc: "A tropa posicionada na casa especial começa ou entra em invisibilidade, evitando foco inicial." },
  { id: "echo_bench",         name: "Banco do Eco",           en: "Echo Bench",         league: "Diamante",   tier: "diamante", icon: "🪞", desc: "Gera cópias da tropa colocada no slot mais à direita do banco a cada rodada!" }
];

export const MODIFIER_MAP = {};
MODIFIERS.forEach(m => { MODIFIER_MAP[m.id] = m; });

/* ---------- EQUIPMENT (24 OFICIAIS S12) ---------- */
export const EQUIPMENT = [
  // Tier 1
  { id: "maidens_shield",   name: "Escudo da Donzela",       tier: 1, icon: "🛡️", desc: "Concede escudo protetor inicial (absorve/quebra após 5 golpes)." },
  { id: "princes_lance",    name: "Lança do Príncipe",       tier: 1, icon: "🔱", desc: "Aumenta drasticamente o dano dos primeiros 3 golpes da tropa." },
  { id: "fishermans_hook",  name: "Gancho do Pescador",      tier: 1, icon: "🪝", desc: "Puxa uma tropa inimiga à distância para perto no início do combate." },
  { id: "valkyries_axe",    name: "Machado da Valquíria",    tier: 1, icon: "🪓", desc: "Os primeiros 3 ataques acertam em giro em área ao redor do portador." },
  { id: "lumberjacks_jar",  name: "Jarra do Lenhador",       tier: 1, icon: "🧪", desc: "Concede Fúria com bônus de velocidade de ataque e movimento." },
  { id: "healers_blessing", name: "Bênção da Curadora",      tier: 1, icon: "💖", desc: "Cura o portador e aliados próximos durante a luta." },
  { id: "pekkas_sword",     name: "Espada da P.E.K.K.A",     tier: 1, icon: "⚔️", desc: "Concede alto bônus de dano bruto aos golpes do portador." },
  { id: "queens_cape",      name: "Capa da Rainha Arqueira", tier: 1, icon: "🧥", desc: "Deixa o portador invisível temporariamente para escapar de foco." },

  // Tier 2 (Emblemas de Atributo)
  { id: "clan_horn",        name: "Trompa do Clã",           tier: 2, icon: "📯", traitGrant: "cla",         desc: "Concede o atributo Clã (+1 na sinergia) durante toda a batalha." },
  { id: "noble_trumpet",    name: "Trombeta Nobre",          tier: 2, icon: "🎺", traitGrant: "nobre",       desc: "Concede o atributo Nobre (+1 na sinergia) com dano extra e redução." },
  { id: "goblin_lute",      name: "Alaúde Goblin",           tier: 2, icon: "🪕", traitGrant: "goblin",      desc: "Concede o atributo Goblin (+1 na sinergia) para gerar Elixir e crítico." },
  { id: "undead_drum",      name: "Tambor Morto-vivo",       tier: 2, icon: "🥁", traitGrant: "mortovivo",   desc: "Concede o atributo Morto-vivo (+1 na sinergia) para escalar HP/dano." },
  { id: "forest_flute",     name: "Flauta da Selva",         tier: 2, icon: "🪈", traitGrant: "selva",       desc: "Concede o atributo Selva (+1 na sinergia) com Vel. Ataque e invisibilidade." },
  { id: "ace_emblem",       name: "Emblema de Ás",           tier: 2, icon: "♠️", traitGrant: "as",          desc: "Concede o atributo Ás (+1 na sinergia): dano bônus, roubo de vida e chance de Capitão." },
  { id: "warrior_emblem",   name: "Emblema de Guerreiro",    tier: 2, icon: "⚔️", traitGrant: "guerreiro",   desc: "Concede o atributo Guerreiro (+1 na sinergia)." },
  { id: "tank_emblem",      name: "Emblema de Tanque",       tier: 2, icon: "🛡️", traitGrant: "tanque",      desc: "Concede o atributo Tanque (+1 na sinergia): escudo e imunidade a controle." },
  { id: "ranger_emblem",    name: "Emblema de Atirador",     tier: 2, icon: "🎯", traitGrant: "atirador",    desc: "Concede o atributo Atirador (+1 na sinergia): acumula Vel. Ataque até 10x." },
  { id: "superstar_emblem", name: "Emblema de Celebridade",  tier: 2, icon: "⭐", traitGrant: "celebridade", desc: "Concede o atributo Celebridade (+1 na sinergia): 50% chance de reconjurar skill." },
  { id: "assassin_emblem",  name: "Emblema de Algoz",        tier: 2, icon: "🗡️", traitGrant: "algoz",       desc: "Concede o atributo Algoz (+1 na sinergia): salta na retaguarda inimiga." },
  { id: "blaster_emblem",   name: "Emblema de Detonador",    tier: 2, icon: "💥", traitGrant: "detonador",   desc: "Concede o atributo Detonador (+1 na sinergia): +1 alcance e dano à distância." },

  // Tier 3 (Lendários)
  { id: "legendary_shield", name: "Escudo Lendário",         tier: 3, icon: "💠", desc: "Escudo lendário de altíssima resistência para segurar toda a linha de frente." },
  { id: "legendary_lance",  name: "Lança Lendária",          tier: 3, icon: "⚡", badge: "AJUSTE S12", desc: "Dano explosivo massivo. Ajuste S12: agora acerta alvo único (dano em área não ativa)." },
  { id: "legendary_axe",    name: "Machado Lendário",        tier: 3, icon: "🔥", desc: "Golpes giratórios lendários devastadores em área ao redor do portador." },
  { id: "duchess_dagger",   name: "Adaga da Duquesa",        tier: 3, icon: "👑", badge: "NOVO POOL S12", desc: "Antes exclusiva da Duquesa das Adagas, agora disponível na Missão Nível 3! Rajada letal." }
];

export const EQUIP_MAP = {};
EQUIPMENT.forEach(e => { EQUIP_MAP[e.id] = e; });

/* =========================================================
   2. HEX GEOMETRY (4x5 SVG VIEWBOX 380x236)
========================================================= */
export const ROWS = 4;
export const COLS = 5;
export const HEX_R = 29;
export const HEX_W = Math.sqrt(3) * HEX_R;
export const START_X = 64;
export const START_Y = 44;
export const STEP_X = HEX_W + 7;
export const STEP_Y = HEX_R * 1.5 + 6;

export const HEX_CELLS = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const offsetX = (r % 2 === 1) ? STEP_X / 2 : 0;
    const cx = +(START_X + c * STEP_X + offsetX).toFixed(2);
    const cy = +(START_Y + r * STEP_Y).toFixed(2);
    HEX_CELLS.push({ key: `${r}-${c}`, r, c, cx, cy });
  }
}

export function hexPoints(cx, cy, radius) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    pts.push(`${(cx + radius * Math.cos(angle)).toFixed(2)},${(cy + radius * Math.sin(angle)).toFixed(2)}`);
  }
  return pts.join(" ");
}
